import { createClient } from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import type { GenericCtx } from "@convex-dev/better-auth/utils";
import type { ActionCtx } from "../_generated/server";
import type { BetterAuthOptions, User } from "better-auth";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { verifyJWT } from "better-auth/crypto";
import { admin } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { polar, checkout, portal, webhooks } from "@polar-sh/better-auth";
import { grantsAccess, hashApiKey, periodEndMs, productTier, TIER_RANK } from "@prowl/shared";

// Polyfill Buffer for Convex runtime — @polar-sh/sdk/webhooks uses
// Buffer.from() for webhook signature verification which isn't available
// in Convex's V8 isolate.
if (typeof globalThis.Buffer === "undefined") {
  // Minimal Buffer.from shim — only supports UTF-8 input to base64 output,
  // which is the specific pattern used by @polar-sh/sdk webhook verification.
  globalThis.Buffer = {
    from(input: string, encoding?: string): { toString(enc: string): string } {
      if (encoding && !/^utf-?8$/i.test(encoding)) {
        throw new Error(`Buffer.from shim: unsupported encoding "${encoding}" (only UTF-8 is supported)`);
      }
      const bytes = new TextEncoder().encode(input);
      return {
        toString(enc: string) {
          if (enc === "base64") {
            let binary = "";
            for (const byte of bytes) {
              binary += String.fromCharCode(byte);
            }
            return btoa(binary);
          }
          throw new Error(`Buffer.toString shim: unsupported encoding "${enc}" (only base64 is supported)`);
        },
      };
    },
  } as unknown as typeof Buffer;
}
import { Polar } from "@polar-sh/sdk";
import { components, internal } from "../_generated/api";
import type { DataModel } from "../_generated/dataModel";
import authConfig from "../auth.config";
import { emailUnconfirmed } from "../account";
import { limitAuthRequest } from "../rateLimits";
import schema from "./schema";

export const authComponent = createClient<DataModel, typeof schema>(
  components.betterAuth,
  {
    local: { schema },
    verbose: false,
  },
);

// Polar billing client
const polarEnv = process.env.POLAR_ENVIRONMENT;
const polarServer: "sandbox" | "production" = (() => {
  if (!polarEnv || polarEnv === "sandbox") return "sandbox";
  if (polarEnv === "production") return "production";
  throw new Error(`Invalid POLAR_ENVIRONMENT: "${polarEnv}". Must be "sandbox" or "production".`);
})();

const polarClient = process.env.POLAR_ACCESS_TOKEN
  ? new Polar({
      accessToken: process.env.POLAR_ACCESS_TOKEN,
      server: polarServer,
    })
  : null;

const PRO_PRODUCT_ID = process.env.POLAR_PRO_PRODUCT_ID;
const MAX_PRODUCT_ID = process.env.POLAR_MAX_PRODUCT_ID;
// One-off 30-day pass. Sold as a Polar order, not a subscription, so it
// arrives through onOrderPaid rather than onSubscriptionCreated.
const SPRINT_PRODUCT_ID = process.env.POLAR_SPRINT_PRODUCT_ID;
export const SPRINT_DAYS = 30;

/** The user id Polar carries, across the camelCase/snake_case it has used. */
function externalUserId(sub: SubscriptionPayload): string | undefined {
  return (
    sub.customer?.externalId ??
    sub.customer?.external_id ??
    sub.customerExternalId ??
    sub.customer_external_id
  ) ?? undefined;
}

/**
 * Polar's own clock for this subscription, so the mutations can drop a replay
 * that predates what the row already knows. modified_at is null until
 * something changes it — a fresh subscription.created has only created_at,
 * and a row with no stamp can order nothing.
 */
function orderingStamp(sub: SubscriptionPayload): { subscriptionModifiedAt?: number } {
  const raw = sub.modifiedAt ?? sub.modified_at ?? sub.createdAt ?? sub.created_at;
  if (raw == null) return {};
  // The SDK hands these over as Date objects, and String(date) renders to the
  // second — so stringifying first silently floored the stamp by up to 999ms,
  // while reconcile wrote the same field from an ISO string at full precision.
  // A later webhook could then stamp lower than an earlier reconcile and be
  // dropped as stale: the guard rejecting exactly what it exists to protect.
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  return Number.isFinite(ms) ? { subscriptionModifiedAt: ms } : {};
}

/**
 * ctx as a webhook handler actually receives it.
 *
 * GenericCtx's union does not expose runMutation, but at runtime an HTTP route
 * handler's ctx is action-like and has it. Borrowing ActionCtx's signature
 * rather than casting to `any` keeps the mutation reference and its arguments
 * type-checked.
 */
type WebhookCtx = GenericCtx<DataModel> & Pick<ActionCtx, "runMutation" | "runQuery" | "scheduler">;

/**
 * The fields this file reads off a Polar subscription payload.
 *
 * Narrower than the SDK's Subscription on purpose — the payload has arrived
 * both camelCase and snake_case across versions, so the reads stay defensive,
 * but naming them keeps a rename in a Polar bump a compile error rather than
 * an undefined that silently leaves a paying customer on free.
 */
type SubscriptionPayload = {
  id: string;
  productId: string;
  /** Polar's lifecycle status. Read by grantsAccess — see finding in review 5. */
  status?: string;
  customerId?: string;
  customer_id?: string;
  cancelAtPeriodEnd?: boolean;
  cancel_at_period_end?: boolean;
  modifiedAt?: string | Date | null;
  modified_at?: string | Date | null;
  createdAt?: string | Date | null;
  created_at?: string | Date | null;
  currentPeriodEnd?: string | Date | null;
  current_period_end?: string | Date | null;
  customerExternalId?: string | null;
  customer_external_id?: string | null;
  customer?: { externalId?: string | null; external_id?: string | null } | null;
};

/**
 * Grant the tier a live Polar subscription pays for.
 *
 * Shared by `subscription.created` and `subscription.active` so that losing
 * either event still gets the customer what they bought. It is only the fast
 * path: tiers.reconcile is what repairs an account whose events never arrived
 * at all, which is how a paying customer sat on free for six months.
 */
async function grantFromSubscription(ctx: GenericCtx<DataModel>, sub: SubscriptionPayload, event: string) {
  const tier = productTier(sub.productId, { pro: PRO_PRODUCT_ID, max: MAX_PRODUCT_ID });
  const userId = externalUserId(sub);
  console.log(`[polar] Subscription ${event}:`, sub.id, "tier:", tier, "userId:", userId);

  if (!tier || !userId) {
    console.error(`[polar] Subscription ${event} not applied — tier:`, tier, "userId:", userId, "sub:", sub.id);
    return;
  }

  // subscription.updated is Polar's catch-all and fires on revoke too, with
  // the same product id. Without this, a revoke's `updated` twin landing after
  // its `revoked` reads as "they are on free, Polar says pro" and hands the
  // tier straight back to a churned customer.
  if (!grantsAccess(sub.status)) {
    console.log(`[polar] Subscription ${event} for ${sub.id} has status ${sub.status} — not granting`);
    return;
  }

  // Polar retries a failed delivery up to ten times with backoff, so events
  // do not arrive in the order they happened. Handing the mutations Polar's
  // own modified_at lets them drop a replay that predates what the row already
  // knows — without it, a stale `created` landing after a cancellation clears
  // it, and the customer is never told when their access stops.
  const ordering = orderingStamp(sub);

  const applied = await (ctx as WebhookCtx).runMutation(internal.tiers.update, {
    userId,
    tier,
    polarCustomerId: sub.customerId ?? sub.customer_id,
    polarSubscriptionId: sub.id,
    ...ordering,
  });
  if (!applied) {
    // The row already holds a newer event for this subscription, or the account
    // has been deleted. Saying "tier updated" here would assert a write that did
    // not happen, on the one path whose logs are what a missed grant gets
    // reconstructed from.
    console.warn(`[polar] Subscription ${event} not applied (stale, or no such account) for user`, userId, "sub:", sub.id);
    return;
  }
  console.log("[polar] Tier updated to", tier, "for user", userId);

  // Both directions, because update() no longer clears the cancellation when
  // the subscription and tier are unchanged. Without the clear branch, a
  // dropped `uncanceled` would leave the row saying "cancelled" forever and
  // the settings page telling a paying customer their access had expired.
  const periodEnd = periodEndMs(sub.currentPeriodEnd ?? sub.current_period_end);
  const cancelling = (sub.cancelAtPeriodEnd ?? sub.cancel_at_period_end) === true;
  if (cancelling && periodEnd !== null) {
    await (ctx as WebhookCtx).runMutation(internal.tiers.markCancelled, {
      userId,
      periodEnd,
      polarSubscriptionId: sub.id,
      ...ordering,
    });
  } else if (cancelling) {
    console.warn(`[polar] Subscription ${event} cancels at period end but gave no usable date:`, sub.id);
  } else {
    await (ctx as WebhookCtx).runMutation(internal.tiers.clearCancellation, {
      userId,
      polarSubscriptionId: sub.id,
      ...ordering,
    });
  }
}

/** The MCP endpoint, as the user pastes it into an AI app. Tokens are issued for this URL only. */
export function mcpResource(): string {
  return `${process.env.SITE_URL ?? "https://pagealert.io"}/api/mcp`;
}

type AuthAdapterFactory = ReturnType<typeof authComponent.adapter>;

/**
 * Writes `revoked: null` on each new refresh token. The provider rotates one
 * by updating the row "where revoked is null", and the Convex adapter in
 * @convex-dev/better-auth 0.12 does not match an unset field against null, so
 * without this every refresh fails and an app is cut off after an hour.
 * 0.13 fixes the match but needs Better Auth 1.7: drop this with that upgrade.
 */
export function withRevocableRefreshTokens(factory: AuthAdapterFactory): AuthAdapterFactory {
  return (options) => {
    const adapter = factory(options);
    const create = adapter.create;
    adapter.create = ((input) =>
      create(
        input.model === "oauthRefreshToken" ? { ...input, data: { ...input.data, revoked: null } } : input
      )) as typeof create;
    return adapter;
  };
}

/** How an OAuth token is stored. Shared with the lookup in connectedApps.ts, so the two cannot drift. */
export const hashOAuthToken = (token: string): Promise<string> => hashApiKey(token);

/** Never throws: a sign-up or a confirmation must not fail because the welcome emails did. */
async function queueWelcome(ctx: GenericCtx<DataModel>, user: { id: string; email: string }): Promise<void> {
  try {
    await (ctx as WebhookCtx).runMutation(internal.onboarding.queueWelcomeSequence, { userId: user.id, email: user.email });
  } catch (e) {
    console.error("[onboarding] failed to queue welcome sequence:", e);
  }
}

export const createAuthOptions = (ctx: GenericCtx<DataModel>) => {
  const plugins: BetterAuthOptions["plugins"] = [
    convex({ authConfig }),
    // Here for impersonation (sessions last its default hour). The plugin
    // checks admins by user id, so it keeps its own allow-list beside
    // SUPER_ADMIN_EMAILS; unset means nobody.
    admin({
      adminUserIds: (process.env.SUPER_ADMIN_USER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean),
    }),
    // Lets the Claude and ChatGPT apps connect to /api/mcp: they cannot send
    // a pasted key, so they register themselves and the user signs in.
    oauthProvider({
      loginPage: "/login",
      consentPage: "/oauth/consent",
      allowDynamicClientRegistration: true,
      // Those apps register before anyone has signed in. Such a client is
      // public: it gets no secret and must use PKCE.
      allowUnauthenticatedClientRegistration: true,
      grantTypes: ["authorization_code", "refresh_token"],
      // No identity scopes: a token is only good for the MCP tools.
      scopes: ["offline_access"],
      validAudiences: [mcpResource()],
      // Tokens stay opaque rows, so convex/connectedApps.ts can check each call
      // against the table and a revoked one stops at once.
      disableJwtPlugin: true,
      storeTokens: { hash: hashOAuthToken },
    }),
  ];

  if (polarClient) {
    plugins.push(
      polar({
        client: polarClient,
        createCustomerOnSignUp: true,
        use: [
          checkout({
            products: [
              ...(PRO_PRODUCT_ID ? [{ productId: PRO_PRODUCT_ID, slug: "pro" }] : []),
              ...(MAX_PRODUCT_ID ? [{ productId: MAX_PRODUCT_ID, slug: "max" }] : []),
              ...(SPRINT_PRODUCT_ID ? [{ productId: SPRINT_PRODUCT_ID, slug: "sprint" }] : []),
            ],
            successUrl: `${process.env.SITE_URL ?? "https://pagealert.io"}/dashboard/settings?upgraded=true`,
            authenticatedUsersOnly: true,
          }),
          portal(),
          ...(process.env.POLAR_WEBHOOK_SECRET ? [webhooks({
            secret: process.env.POLAR_WEBHOOK_SECRET,

            // Polar sends `created` when the subscription record appears and
            // `active` once it is paid for. Both grant, because either can be
            // the one that goes missing. Whichever lands second re-writes the
            // same tier, and tierAlert stays silent on an unchanged one, so a
            // customer is never announced as a second sale.
            onSubscriptionCreated: async (payload) => {
              await grantFromSubscription(ctx, payload.data, "created");
            },

            onSubscriptionActive: async (payload) => {
              await grantFromSubscription(ctx, payload.data, "active");
            },

            // Polar's catch-all, and the only event an in-place plan change
            // fires: neither created nor active re-fires when someone moves
            // pro → max in the portal. Without this they pay max rates on pro
            // limits until the next morning's reconcile.
            //
            // A downgrade is deliberately not applied here. Reducing a tier on
            // a catch-all event that also fires for cancellations, renewals and
            // past-due would take access away on the strength of whichever
            // payload arrived last; reconcile reports it for a person instead.
            onSubscriptionUpdated: async (payload) => {
              const sub = payload.data as SubscriptionPayload;
              const userId = externalUserId(sub);
              const tier = productTier(sub.productId, { pro: PRO_PRODUCT_ID, max: MAX_PRODUCT_ID });
              if (!userId || !tier) return;

              // Stored tier, not the effective one: a live grant can put a
              // customer at max while their subscription row still says pro,
              // and skipping the write there leaves the row on pro to collapse
              // to free the moment the grant lapses.
              const stored = await (ctx as WebhookCtx).runQuery(internal.tiers.storedTierFor, { userId });
              if (TIER_RANK[stored] >= TIER_RANK[tier]) return;
              await grantFromSubscription(ctx, payload.data, "updated");
            },

            onSubscriptionCanceled: async (payload) => {
              const sub = payload.data as SubscriptionPayload;
              const userId = externalUserId(sub);

              // Don't downgrade tier — user keeps access until period ends.
              // Just mark the subscription as cancelled with the period end date.
              if (userId) {
                const periodEnd = periodEndMs(sub.currentPeriodEnd ?? sub.current_period_end);

                if (periodEnd === null) {
                  console.warn("[polar] Subscription canceled but no periodEnd found:", sub.id, "userId:", userId);
                }

                await (ctx as WebhookCtx).runMutation(internal.tiers.markCancelled, {
                  userId,
                  periodEnd: periodEnd ?? Date.now() + 30 * 24 * 60 * 60 * 1000, // fallback: 30 days

                  polarSubscriptionId: sub.id,
                  // Without a stamp here the ordering guard has nothing to
                  // compare against, and a retried `created` walks straight
                  // over this cancellation.
                  ...orderingStamp(sub),
                });
              }
            },

            // The reverse: a customer who resubscribes before the period ends.
            // Unhandled, the row stayed cancelled and the settings page went on
            // telling a paying customer their access had expired.
            onSubscriptionUncanceled: async (payload) => {
              const sub = payload.data as SubscriptionPayload;
              const userId = externalUserId(sub);
              console.log("[polar] Subscription uncanceled:", sub.id, "userId:", userId);
              if (!userId) return;
              await (ctx as WebhookCtx).runMutation(internal.tiers.clearCancellation, {
                userId,
                polarSubscriptionId: sub.id,
                ...orderingStamp(sub),
              });
            },

            onSubscriptionRevoked: async (payload) => {
              const sub = payload.data as SubscriptionPayload;
              const userId = externalUserId(sub);
              console.log("[polar] Subscription revoked:", sub.id, "userId:", userId);

              if (userId) {
                const applied = await (ctx as WebhookCtx).runMutation(internal.tiers.update, {
                  userId,
                  tier: "free" as const,
                  polarCustomerId: sub.customerId ?? sub.customer_id,
                  polarSubscriptionId: sub.id,
                  ...orderingStamp(sub),
                });
                // The path that takes access away needs the same honesty as
                // the one that grants it: a refused write must not log as done.
                console.log(
                  applied
                    ? `[polar] Tier downgraded to free for user ${userId}`
                    : `[polar] Revoke for ${sub.id} not applied to ${userId} (stale, superseded or no such account)`,
                );
              }
            },

            // Fires for every paid order, including subscription renewals, so
            // the product check is what makes this the pass handler and not a
            // second path into the subscription tiers.
            onOrderPaid: async (payload) => {
              const order = payload.data as Record<string, unknown>;
              const productId = (order.productId ?? order.product_id) as string | undefined;
              console.log("[polar] Order paid:", order.id, "product:", productId);

              if (!SPRINT_PRODUCT_ID || productId !== SPRINT_PRODUCT_ID) return;

              const customer = order.customer as Record<string, unknown> | undefined;
              const userId = (customer?.externalId ??
                customer?.external_id ??
                order.customerExternalId ??
                order.customer_external_id) as string | undefined;

              if (!userId) {
                console.error("[polar] Sprint pass paid but no external user id on order", order.id);
                return;
              }

              await (ctx as WebhookCtx).runMutation(internal.tiers.grantPass, {
                userId,
                tier: "sprint" as const,
                days: SPRINT_DAYS,
                orderId: String(order.id),
                polarCustomerId: (order.customerId ?? order.customer_id) as string | undefined,
              });
              console.log("[polar] Sprint pass granted to", userId, "for", SPRINT_DAYS, "days");
            },
          })] : []),
        ],
      })
    );
  }

  return {
    appName: "PageAlert",
    baseURL: process.env.SITE_URL,
    secret: process.env.BETTER_AUTH_SECRET,
    database: withRevocableRefreshTokens(authComponent.adapter(ctx)),
    user: {
      additionalFields: {
        // Set on every account made from now on. Older ones have no value, which
        // is what keeps their alerts coming: see emailUnconfirmed in account.ts.
        mustVerifyEmail: { type: "boolean", required: false, defaultValue: true, input: false },
      },
    },
    emailAndPassword: {
      enabled: true,
      // Scheduled, not awaited: a slower answer would say the address has an account.
      sendResetPassword: async ({ user, token }) => {
        await (ctx as WebhookCtx).scheduler.runAfter(0, internal.emails.sendPasswordReset, { to: user.email, token });
      },
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        if (!emailUnconfirmed(user)) return;
        await (ctx as WebhookCtx).runMutation(internal.account.confirmEmailByReset, { userId: user.id, email: user.email });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      expiresIn: 24 * 60 * 60,
      sendVerificationEmail: async ({ user, token }) => {
        await (ctx as WebhookCtx).scheduler.runAfter(0, internal.emails.sendConfirmEmail, { to: user.email, token });
      },
      afterEmailVerification: async (user: User & { mustVerifyEmail?: boolean | null }) => {
        if (user.mustVerifyEmail) await queueWelcome(ctx, user);
      },
    },
    socialProviders: {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID!,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      },
      github: {
        clientId: process.env.GITHUB_CLIENT_ID!,
        clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      },
    },
    plugins,
    // It counts in memory, by an address the caller can choose. See rateLimits.ts.
    rateLimit: { enabled: false },
    hooks: {
      before: createAuthMiddleware(async (request) => {
        await limitAuthRequest(ctx as WebhookCtx, request);
        // The plugin's own limits count in memory, which Convex does not keep between requests.
        if (request.path === "/oauth2/register") {
          // Refused by the endpoint, so it adds no row.
          if (!request.body?.redirect_uris) return;
          const allowed = await (ctx as WebhookCtx)
            .runMutation(internal.connectedApps.claimRegistration, {})
            .catch((e: unknown) => {
              // Registrations at the same moment can collide on the count.
              console.warn("[oauth] registration not counted:", e);
              return true;
            });
          if (allowed) return;
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many apps are connecting right now. Try again later." });
        }
        // The person at the address may not be who signed up. Their click alone
        // must not switch on an account whose password a stranger knows.
        if (request.path === "/verify-email") {
          const sent = await verifyJWT<{ email: string }>(request.query?.token ?? "", request.context.secret);
          const session = sent && (await getSessionFromCtx(request));
          if (sent && session?.user.email !== sent.email) {
            throw new APIError("UNAUTHORIZED", { code: "SIGN_IN_TO_CONFIRM", message: "Sign in to confirm your email" });
          }
        }
        // A checkout's options are the ones set above. A request only picks the plan.
        if (request.path !== "/checkout") return;
        if (!request.body?.slug || Object.keys(request.body).some((key) => key !== "slug")) {
          throw new APIError("BAD_REQUEST", { message: "A checkout takes only a plan" });
        }
      }),
    },
    // The admin plugin is here only for impersonation. Its other routes would
    // ban and delete around bannedUsers and deleteAllUserData, so they're off.
    disabledPaths: [
      // Nothing uses these, and each is one more place to guess a password.
      "/change-password",
      "/verify-password",
      "/admin/set-role",
      "/admin/get-user",
      "/admin/create-user",
      "/admin/update-user",
      "/admin/list-users",
      "/admin/list-user-sessions",
      "/admin/unban-user",
      "/admin/ban-user",
      "/admin/revoke-user-session",
      "/admin/revoke-user-sessions",
      "/admin/remove-user",
      "/admin/set-user-password",
      "/admin/has-permission",
    ],
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await (ctx as WebhookCtx).scheduler.runAfter(0, internal.admin.notify, { text: `New signup: ${user.email}` });
            // Google and GitHub have checked the address. Others get theirs on confirming it.
            if (user.emailVerified) await queueWelcome(ctx, user);
          },
        },
      },
    },
  } satisfies BetterAuthOptions;
};

export const options = createAuthOptions({} as GenericCtx<DataModel>);

export const createAuth = (ctx: GenericCtx<DataModel>) => {
  return betterAuth(createAuthOptions(ctx));
};
