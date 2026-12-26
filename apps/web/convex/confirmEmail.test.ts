/// <reference types="vite/client" />
import { hashPassword } from "better-auth/crypto";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components, internal } from "./_generated/api";
import betterAuthSchema from "./betterAuth/schema";
import schema from "./schema";
import { SITE_KEY_HEADER, VISITOR_HEADER } from "./shared";

const SITE = "https://pagealert.test";

// Read when betterAuth/auth.ts loads, so they are set before any import.
vi.hoisted(() => {
  Object.assign(process.env, {
    SITE_URL: "https://pagealert.test",
    CONVEX_SITE_URL: "https://pagealert.test",
    BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-to-use",
    GITHUB_CLIENT_ID: "gh",
    GITHUB_CLIENT_SECRET: "gh-secret",
  });
});

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2027, 0, 1);
const PASSWORD = "correct horse battery";

type Email = { to: string[]; subject: string; text: string; html: string };
let sent: Email[];
/** Who GitHub says is signing in. */
let github: { id: number; email: string; verified: boolean };

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("SCRAPER_API_KEY", "the-shared-key");
  vi.stubEnv("UNSUBSCRIBE_SECRET", "test-secret");
  vi.stubEnv("ONBOARDING_EMAILS_ENABLED", "true");
  sent = [];
  vi.stubGlobal("fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://api.resend.com/emails") {
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "re_1" });
    }
    if (url.includes("login/oauth/access_token")) return Response.json({ access_token: "tok", token_type: "bearer", scope: "user:email" });
    if (url.endsWith("api.github.com/user/emails")) {
      return Response.json([{ email: github.email, primary: true, verified: github.verified, visibility: null }]);
    }
    if (url.endsWith("api.github.com/user")) {
      return Response.json({ id: github.id, login: "ann", name: "Ann", email: github.email, avatar_url: "" });
    }
    return Response.json({}, { status: 500 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

let visitors = 0;

function setup() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const request = async (path: string, init: { body?: unknown; cookie?: string } = {}) => {
    const res = await t.fetch(`/api/auth${path}`, {
      method: init.body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Origin: SITE,
        cookie: init.cookie ?? "",
        // A new visitor each time, so the login limits stay out of these tests.
        [VISITOR_HEADER]: `visitor-${visitors++}`,
        [SITE_KEY_HEADER]: "the-shared-key",
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    return { status: res.status, cookie, location: res.headers.get("location"), json: await res.json().catch(() => null) };
  };
  const signUp = (email: string, extra: object = {}) =>
    request("/sign-up/email", { body: { name: "Buy pills now", email, password: PASSWORD, ...extra } });
  const signIn = (email: string, password = PASSWORD) => request("/sign-in/email", { body: { email, password } });
  const user = (email: string) =>
    t.query(components.betterAuth.adapter.findOne, { model: "user", where: [{ field: "email", operator: "eq", value: email }] });
  return { t, request, signUp, signIn, user };
}
type App = ReturnType<typeof setup>;

/** An account made before sign-ups had to confirm: unverified, and with none of the new fields. */
async function oldAccount({ t }: App, email: string): Promise<string> {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: { model: "user", data: { name: "Old", email, emailVerified: false, createdAt: 0, updatedAt: 0 } },
  })) as { _id: string };
  await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "account",
      data: { userId: user._id, accountId: user._id, providerId: "credential", password: await hashPassword(PASSWORD), createdAt: 0, updatedAt: 0 },
    },
  });
  return user._id;
}

const tokenIn = (email: Email | undefined, page: string) => {
  const token = email?.text.match(new RegExp(`${SITE}/${page}#(\\S+)`))?.[1];
  expect(email?.html).toContain(`${SITE}/${page}#${token}`);
  return token!;
};

const emailsTo = (address: string) => sent.filter((e) => e.to[0] === address);

const addMonitor = ({ t }: App, userId: string) =>
  t.run((ctx) =>
    ctx.db.insert("monitors", {
      userId, name: "Buy pills now", url: "https://shop.test/switch", prompt: "a switch",
      status: "active", checkInterval: "24h", matchCount: 0, createdAt: START, updatedAt: START,
    })
  );

const alertTo = async ({ t }: App, to: string, monitorId = "m_1") => {
  const before = sent.length;
  await t.action(internal.emails.sendMatchAlert, {
    to, monitorName: "Switch 2", monitorId, url: "https://shop.test/switch", openUrl: "https://pagealert.io/go/tok?via=email", matchCount: 1, matches: [{ title: "Switch 2" }], totalItems: 4,
  });
  return sent.length - before;
};

describe("an account from before this change", () => {
  // About 90 real people, mostly never verified. Holding them back would lock
  // them out or stop the alerts they rely on.
  test("still signs in, still gets every alert, and is asked for nothing", async () => {
    const app = setup();
    const id = await oldAccount(app, "old@example.com");
    expect((await app.signIn("old@example.com")).status).toBe(200);
    expect(await alertTo(app, "old@example.com")).toBe(1);
    const me = app.t.withIdentity({ subject: id, email: "old@example.com" });
    expect(await me.query(api.account.emailToConfirm, {})).toBeNull();
    await me.action(api.notifications.sendTestEmail, {});
    expect(emailsTo("old@example.com")).toHaveLength(2);
    // Nothing they do while signed in puts them in the new group either.
    const { cookie } = await app.signIn("old@example.com");
    expect((await app.request("/update-user", { body: { name: "Older" }, cookie })).status).toBe(200);
    expect(await alertTo(app, "old@example.com")).toBe(1);
  });

  // The hold looks the address up. If that ever misses, an alert must still go.
  test("still gets alerts at an address that matches no account", async () => {
    const app = setup();
    const id = await oldAccount(app, "old@example.com");
    expect(await alertTo(app, "elsewhere@example.com", await addMonitor(app, id))).toBe(1);
  });

  test("a password reset keeps their API keys and sends no welcome email", async () => {
    const app = setup();
    const id = await oldAccount(app, "old@example.com");
    await app.t.withIdentity({ subject: id, email: "old@example.com" }).mutation(api.apiKeys.create, { name: "Claude" });
    await app.request("/request-password-reset", { body: { email: "old@example.com" } });
    const token = tokenIn(sent[0], "reset-password");
    expect((await app.request("/reset-password", { body: { token, newPassword: "a brand new password" } })).status).toBe(200);
    expect(await app.t.run((ctx) => ctx.db.query("apiKeys").collect())).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

test("an old account that confirms its address anyway is not welcomed as new", async () => {
  const app = setup();
  await oldAccount(app, "old@example.com");
  const { cookie } = await app.signIn("old@example.com");
  await app.request("/send-verification-email", { body: { email: "old@example.com" }, cookie });
  expect((await app.request(`/verify-email?token=${tokenIn(sent[0], "verify-email")}`, { cookie })).status).toBe(200);
  expect(sent).toHaveLength(1);
});

describe("a new password sign-up", () => {
  test("is let in straight away, and gets one email, with nothing in it the sign-up wrote", async () => {
    const app = setup();
    const { status, cookie } = await app.signUp("new@example.com");
    expect(status).toBe(200);
    expect((await app.request("/get-session", { cookie })).json?.user.email).toBe("new@example.com");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toEqual(["new@example.com"]);
    expect(JSON.stringify(sent[0])).not.toContain("pills");
  });

  // Otherwise anyone could have PageAlert email a stranger text of their choosing.
  test("sends no alert to the address until its owner confirms it", async () => {
    const app = setup();
    const { cookie } = await app.signUp("new@example.com");
    const token = tokenIn(sent[0], "verify-email");
    const { _id } = await app.user("new@example.com");
    const me = app.t.withIdentity({ subject: _id, email: "new@example.com" });

    expect(await alertTo(app, "new@example.com")).toBe(0);
    expect(await alertTo(app, "New@Example.com")).toBe(0);
    expect(await me.query(api.account.emailToConfirm, {})).toBe("new@example.com");
    await expect(me.action(api.notifications.sendTestEmail, {})).rejects.toThrow("Confirm your email");

    expect((await app.request(`/verify-email?token=${token}`, { cookie })).status).toBe(200);
    expect(await me.query(api.account.emailToConfirm, {})).toBeNull();
    expect(await alertTo(app, "new@example.com")).toBe(1);
  });

  // A token outlives its account by up to 15 minutes, and sign-up needs no inbox.
  test("cannot be deleted to get a test email out", async () => {
    const app = setup();
    await app.signUp("victim@example.com");
    const { _id } = await app.user("victim@example.com");
    const me = app.t.withIdentity({ subject: _id, email: "victim@example.com" });
    await me.mutation(api.account.deleteAccount, {});
    await expect(me.action(api.notifications.sendTestEmail, {})).rejects.toThrow("Confirm your email");
    expect(emailsTo("victim@example.com")).toHaveLength(1);
  });

  // A check can already be running when its account goes.
  test("cannot be deleted during a check to get an alert out", async () => {
    const app = setup();
    await app.signUp("victim@example.com");
    const { _id } = await app.user("victim@example.com");
    const swept = await addMonitor(app, _id);
    await app.t.withIdentity({ subject: _id, email: "victim@example.com" }).mutation(api.account.deleteAccount, {});
    expect(await alertTo(app, "victim@example.com", swept)).toBe(0);
    // A big account's monitors go a batch at a time, after the account itself.
    expect(await alertTo(app, "victim@example.com", await addMonitor(app, _id))).toBe(0);
  });

  test("gets the welcome email once, after confirming", async () => {
    const app = setup();
    const { cookie } = await app.signUp("new@example.com");
    const token = tokenIn(sent[0], "verify-email");
    expect(emailsTo("new@example.com")).toHaveLength(1);
    await app.request(`/verify-email?token=${token}`, { cookie });
    await app.request(`/verify-email?token=${token}`, { cookie });
    expect(emailsTo("new@example.com").filter((e) => e.subject.startsWith("Welcome"))).toHaveLength(1);
  });

  test.each([{ mustVerifyEmail: false }, { emailVerified: true }])("cannot opt out of confirming with %o", async (extra) => {
    const app = setup();
    const { cookie } = await app.signUp("new@example.com", extra);
    await app.request("/update-user", { body: { name: "x", ...extra }, cookie });
    expect(await alertTo(app, "new@example.com")).toBe(0);
  });

  // The person at the address may never have signed up. Their click alone must
  // not switch on an account whose password a stranger knows.
  test("the link does nothing for someone who is not signed in to that account", async () => {
    const app = setup();
    await app.signUp("victim@example.com");
    const token = tokenIn(sent[0], "verify-email");
    const other = await app.signUp("other@example.com");
    for (const cookie of ["", other.cookie]) {
      const res = await app.request(`/verify-email?token=${token}`, { cookie });
      expect([res.status, res.json?.code]).toEqual([401, "SIGN_IN_TO_CONFIRM"]);
    }
    expect(await alertTo(app, "victim@example.com")).toBe(0);
  });

  test("the link works for 24 hours, and a resend makes a fresh one", async () => {
    const app = setup();
    const { cookie } = await app.signUp("new@example.com");
    const first = tokenIn(sent[0], "verify-email");
    vi.setSystemTime(START + 24 * HOUR + 1000);
    const late = await app.request(`/verify-email?token=${first}`, { cookie });
    expect(late.json?.code).toBe("TOKEN_EXPIRED");
    await app.request("/send-verification-email", { body: { email: "new@example.com" }, cookie });
    vi.setSystemTime(Date.now() + 24 * HOUR - 10 * MINUTE);
    expect((await app.request(`/verify-email?token=${tokenIn(sent[1], "verify-email")}`, { cookie })).status).toBe(200);
  });

  // SUPER_ADMIN_EMAILS matches on the address, so it must be a proven one.
  test("an admin's address gives no admin access until it is confirmed", async () => {
    vi.stubEnv("SUPER_ADMIN_EMAILS", "boss@example.com");
    const app = setup();
    const { cookie } = await app.signUp("boss@example.com");
    const { _id } = await app.user("boss@example.com");
    const { json } = await app.request("/get-session", { cookie });
    const me = app.t.withIdentity({ subject: _id, email: "boss@example.com", sessionId: json?.session.id });
    await expect(me.query(api.admin.overview, {})).rejects.toThrow("Not authorised");
    expect(await me.query(api.admin.isAdmin, {})).toBe(false);
    await app.request(`/verify-email?token=${tokenIn(sent[0], "verify-email")}`, { cookie });
    expect(await me.query(api.admin.overview, {})).toBeTruthy();
    expect(await me.query(api.admin.isAdmin, {})).toBe(true);
  });
});

describe("GitHub sign-in", () => {
  async function signInWithGithub(app: App) {
    const start = await app.request("/sign-in/social", { body: { provider: "github", callbackURL: "/dashboard" } });
    const state = new URL(start.json.url).searchParams.get("state");
    return app.request(`/callback/github?code=abc&state=${state}`, { cookie: start.cookie });
  }

  test("a new user whose address GitHub has verified is asked for nothing", async () => {
    const app = setup();
    github = { id: 7, email: "gh@example.com", verified: true };
    const back = await signInWithGithub(app);
    expect(back.location).toContain("/dashboard");
    expect(back.location).not.toContain("error");
    expect(emailsTo("gh@example.com").map((e) => e.subject)).toEqual([expect.stringContaining("Welcome")]);
    expect(await alertTo(app, "gh@example.com")).toBe(1);
  });

  test("a new user whose address GitHub has not verified confirms it like anyone else", async () => {
    const app = setup();
    github = { id: 7, email: "gh@example.com", verified: false };
    const { cookie } = await signInWithGithub(app);
    expect(await alertTo(app, "gh@example.com")).toBe(0);
    await app.request(`/verify-email?token=${tokenIn(sent[0], "verify-email")}`, { cookie });
    expect(await alertTo(app, "gh@example.com")).toBe(1);
  });

  test("cannot get back in to an unconfirmed account after its owner resets the password", async () => {
    const app = setup();
    github = { id: 7, email: "victim@example.com", verified: false };
    await signInWithGithub(app);
    await app.request("/request-password-reset", { body: { email: "victim@example.com" } });
    await app.request("/reset-password", { body: { token: tokenIn(sent.at(-1), "reset-password"), newPassword: "a brand new password" } });
    const back = await signInWithGithub(app);
    expect((await app.request("/get-session", { cookie: back.cookie })).json).toBeNull();
    expect((await app.signIn("victim@example.com", "a brand new password")).status).toBe(200);
  });

  test("joins a confirmed password account, and never one nobody confirmed", async () => {
    const app = setup();
    github = { id: 7, email: "new@example.com", verified: true };
    const { cookie } = await app.signUp("new@example.com");
    expect((await signInWithGithub(app)).location).toContain("error");
    await app.request(`/verify-email?token=${tokenIn(sent[0], "verify-email")}`, { cookie });
    expect((await signInWithGithub(app)).location).not.toContain("error");
    const { _id } = await app.user("new@example.com");
    const accounts = await app.t.query(components.betterAuth.adapter.findMany, {
      model: "account", where: [{ field: "userId", operator: "eq", value: _id }], paginationOpts: { numItems: 10, cursor: null },
    });
    expect(accounts.page.map((a: { providerId: string }) => a.providerId).sort()).toEqual(["credential", "github"]);
  });
});

describe("password reset", () => {
  test("answers the same whether or not the address has an account", async () => {
    const app = setup();
    await oldAccount(app, "old@example.com");
    const known = await app.request("/request-password-reset", { body: { email: "old@example.com" } });
    const unknown = await app.request("/request-password-reset", { body: { email: "nobody@example.com" } });
    expect(known).toEqual(unknown);
    expect(known.status).toBe(200);
    expect(sent.map((e) => e.to)).toEqual([["old@example.com"]]);
  });

  test("swaps the password, ends every session, and the link works once", async () => {
    const app = setup();
    await oldAccount(app, "old@example.com");
    const elsewhere = await app.signIn("old@example.com");
    await app.request("/request-password-reset", { body: { email: "old@example.com" } });
    const token = tokenIn(sent[0], "reset-password");
    const reset = (newPassword: string) => app.request("/reset-password", { body: { token, newPassword } });
    expect((await reset("a brand new password")).status).toBe(200);

    expect((await app.request("/get-session", { cookie: elsewhere.cookie })).json).toBeNull();
    expect((await app.signIn("old@example.com")).status).toBe(401);
    expect((await app.signIn("old@example.com", "a brand new password")).status).toBe(200);
    expect((await reset("another password")).json?.code).toBe("INVALID_TOKEN");
  });

  test.each([
    [59 * MINUTE, 200],
    [HOUR + 1000, 400],
  ])("a link %i ms old answers %i: it lasts an hour", async (age, status) => {
    const app = setup();
    await oldAccount(app, "old@example.com");
    await app.request("/request-password-reset", { body: { email: "old@example.com" } });
    vi.setSystemTime(START + age);
    const token = tokenIn(sent[0], "reset-password");
    expect((await app.request("/reset-password", { body: { token, newPassword: "a brand new password" } })).status).toBe(status);
  });

  // The link went to the inbox, so it proves the address. Whoever made the
  // account may be a stranger, so what they set up to get back in goes.
  test("on an account nobody confirmed, confirms it and cuts off everything that reaches someone else", async () => {
    const app = setup();
    const stranger = await app.signUp("victim@example.com");
    const { _id } = await app.user("victim@example.com");
    await app.t.withIdentity({ subject: _id, email: "victim@example.com" }).mutation(api.apiKeys.create, { name: "Mine" });
    await app.t.run(async (ctx) => {
      await ctx.db.insert("notificationSettings", { userId: _id, channel: "telegram", enabled: true, target: "stranger" });
      await ctx.db.insert("notificationSettings", { userId: "someone-else", channel: "telegram", enabled: true, target: "theirs" });
      await ctx.db.insert("pushSubscriptions", { userId: _id, endpoint: "https://push.test/x", p256dh: "k", auth: "a", createdAt: START });
    });
    await app.t.mutation(components.betterAuth.adapter.create, {
      input: { model: "oauthConsent", data: { clientId: "strangers-app", userId: _id, scopes: ["mcp"] } },
    });
    await app.request("/request-password-reset", { body: { email: "victim@example.com" } });
    await app.request("/reset-password", { body: { token: tokenIn(sent[1], "reset-password"), newPassword: "a brand new password" } });

    expect(await app.t.run((ctx) => ctx.db.query("apiKeys").collect())).toEqual([]);
    expect(await app.t.run((ctx) => ctx.db.query("pushSubscriptions").collect())).toEqual([]);
    const apps = await app.t.query(components.betterAuth.adapter.findMany, {
      model: "oauthConsent", where: [{ field: "userId", operator: "eq", value: _id }], paginationOpts: { numItems: 10, cursor: null },
    });
    expect(apps.page).toEqual([]);
    expect((await app.t.run((ctx) => ctx.db.query("notificationSettings").collect())).map((s) => s.userId)).toEqual(["someone-else"]);
    expect((await app.request("/get-session", { cookie: stranger.cookie })).json).toBeNull();
    expect((await app.signIn("victim@example.com")).status).toBe(401);
    expect(await alertTo(app, "victim@example.com")).toBe(1);
    expect(emailsTo("victim@example.com").filter((e) => e.subject.startsWith("Welcome"))).toHaveLength(1);
  });

  // The reset takes their channels away. A monitor set to one of those alone
  // would then alert nobody, and nothing would say so.
  test("on an account nobody confirmed, monitors that never emailed start to", async () => {
    const app = setup();
    await app.signUp("ann@example.com");
    const { _id } = await app.user("ann@example.com");
    const channelsOf = { telegram: ["telegram"], everything: undefined, silent: [], theirs: ["telegram"] } as const;
    const ids: Record<string, Awaited<ReturnType<typeof addMonitor>>> = {};
    for (const [name, channels] of Object.entries(channelsOf)) {
      ids[name] = await addMonitor(app, name === "theirs" ? "someone-else" : _id);
      await app.t.run((ctx) => ctx.db.patch(ids[name], { notificationChannels: channels && [...channels] }));
    }
    const product = await app.t.run(async (ctx) => {
      await ctx.db.insert("channelRollouts", { userId: _id, channel: "telegram", at: START });
      await ctx.db.insert("channelClaims", { channel: "telegram", target: "chat", userId: _id, claimedAt: START });
      await ctx.db.insert("phoneVerifications", { userId: _id, phone: "+447700900000", code: "123456", expiresAt: START, attempts: 0 });
      return ctx.db.insert("monitorGroups", {
        userId: _id, name: "Switch", region: "UK", alertOn: {}, notificationChannels: ["telegram"], checkInterval: "24h", listings: [], createdAt: START, updatedAt: START,
      });
    });
    await app.t.mutation(internal.account.confirmEmailByReset, { userId: _id, email: "ann@example.com" });

    const channels = async (name: string) => (await app.t.run((ctx) => ctx.db.get(ids[name])))?.notificationChannels;
    expect(await channels("telegram")).toEqual(["telegram", "email"]);
    expect(await channels("everything")).toBeUndefined();
    expect(await channels("silent")).toEqual([]);
    expect(await channels("theirs")).toEqual(["telegram"]);
    // A shop added to the product later copies its channels.
    expect((await app.t.run((ctx) => ctx.db.get(product)))?.notificationChannels).toEqual(["telegram", "email"]);
    // Left behind, it would stop their own Telegram being turned on when they connect it.
    expect(await app.t.run((ctx) => ctx.db.query("channelRollouts").collect())).toEqual([]);
    expect(await app.t.run((ctx) => ctx.db.query("channelClaims").collect())).toEqual([]);
    expect(await app.t.run((ctx) => ctx.db.query("phoneVerifications").collect())).toEqual([]);
  });

  // Better Auth ends the sessions after our clean-up. In between, the stranger
  // could put back what it removed, so it ends them itself.
  test("the clean-up of an unconfirmed account ends its sessions in the same step", async () => {
    const app = setup();
    const { cookie } = await app.signUp("victim@example.com");
    const { _id } = await app.user("victim@example.com");
    await app.t.mutation(internal.account.confirmEmailByReset, { userId: _id, email: "victim@example.com" });
    expect((await app.request("/get-session", { cookie })).json).toBeNull();
  });

  // A Convex token outlives its session by up to 15 minutes, and an API key made
  // with it would last for good.
  test("a token from before the reset cannot make an API key, add a channel or delete the account", async () => {
    const app = setup();
    const id = await oldAccount(app, "old@example.com");
    const tokenFor = async (cookie: string) => {
      const { json } = await app.request("/get-session", { cookie });
      return app.t.withIdentity({ subject: id, email: "old@example.com", sessionId: json?.session.id });
    };
    const before = await tokenFor((await app.signIn("old@example.com")).cookie);
    await before.mutation(api.apiKeys.create, { name: "Mine" });
    await app.request("/request-password-reset", { body: { email: "old@example.com" } });
    await app.request("/reset-password", { body: { token: tokenIn(sent[0], "reset-password"), newPassword: "a brand new password" } });

    await expect(before.mutation(api.apiKeys.create, { name: "Theirs" })).rejects.toThrow("signed out");
    await expect(before.mutation(api.account.deleteAccount, {})).rejects.toThrow("signed out");
    await expect(
      before.mutation(api.notificationSettings.upsert, { channel: "telegram", enabled: true, target: "12345" })
    ).rejects.toThrow("signed out");
    const after = await tokenFor((await app.signIn("old@example.com", "a brand new password")).cookie);
    await after.mutation(api.apiKeys.create, { name: "New" });
  });
});
