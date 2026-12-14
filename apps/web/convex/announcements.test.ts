/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import schema from "./schema";
import betterAuthSchema from "./betterAuth/schema";
import { api, components, internal } from "./_generated/api";
import { authComponent } from "./betterAuth/auth";
import { ANNOUNCEMENT_BATCH_SIZE, FREE_PLAN_6H_FROM, MAX_SEND_LIMIT, freePlan6h } from "./announcements";
import { PLANS } from "../lib/plans";
import { verifyUnsubscribeToken } from "./unsubscribe";

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

const KEY = "sms-alerts-2026-10";
const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

type Payload = { to: string[]; subject: string; html: string; text: string; headers: Record<string, string> };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubEnv("UNSUBSCRIBE_SECRET", "test-secret");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ADMIN_EMAIL", "admin@example.com");
  vi.stubEnv("CONVEX_SITE_URL", "https://example.convex.site");
  fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    const sent = JSON.parse(init.body) as Payload[];
    return new Response(JSON.stringify({ data: sent.map((_, i) => ({ id: `re_${i}` })) }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function harness() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  return t;
}
type T = ReturnType<typeof harness>;

async function seedUser(t: T, email: string | null, emailVerified = true, createdAt = NOW): Promise<string> {
  const user = (await t.mutation(components.betterAuth.adapter.create, {
    input: {
      model: "user",
      data: { name: "A Person", email: email ?? "", emailVerified, createdAt, updatedAt: createdAt },
    },
  })) as { _id: string };
  return user._id;
}

function sentPayloads(): Payload[] {
  return fetchMock.mock.calls.flatMap(([, init]) => JSON.parse((init as { body: string }).body) as Payload[]);
}

describe("announcements.send", () => {
  it("dry run is the default, sends nothing, records nothing, and counts who would get it", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    await seedUser(t, "b@example.com");

    const result = await t.action(internal.announcements.send, { key: KEY });

    expect(result).toMatchObject({ dryRun: true, wouldSend: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
    const rows = await t.run((ctx) => ctx.db.query("announcementSends").collect());
    expect(rows).toHaveLength(0);
  });

  it("skips opted-out users and users with no email, in the dry run and the real one", async () => {
    const t = harness();
    await seedUser(t, "keep@example.com");
    const gone = await seedUser(t, "gone@example.com");
    await seedUser(t, null);
    await t.run((ctx) => ctx.db.insert("emailOptOuts", { userId: gone, category: "updates", optedOutAt: NOW }));

    const dry = await t.action(internal.announcements.send, { key: KEY, dryRun: true });
    expect(dry).toMatchObject({ wouldSend: 1 });

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(sentPayloads().map((p) => p.to)).toEqual([["keep@example.com"]]);
  });

  it("gives each recipient their own working one-click unsubscribe link and headers", async () => {
    const t = harness();
    const a = await seedUser(t, "a@example.com");
    const b = await seedUser(t, "b@example.com");

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    const payloads = sentPayloads();
    expect(payloads).toHaveLength(2);
    for (const [userId, email] of [
      [a, "a@example.com"],
      [b, "b@example.com"],
    ]) {
      const p = payloads.find((x) => x.to[0] === email)!;
      const header = p.headers["List-Unsubscribe"];
      const url = new URL(header.slice(1, -1));
      expect(url.origin + url.pathname).toBe("https://example.convex.site/unsubscribe");
      expect(url.searchParams.get("u")).toBe(userId);
      expect(await verifyUnsubscribeToken(userId, url.searchParams.get("t") ?? "")).toBe(true);
      expect(p.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(p.html).toContain("/unsubscribe?u=");
      expect(p.text).toContain("/unsubscribe?u=");
    }
  });

  it("does not send twice when run again", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    const second = await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ sent: 0 });
  });

  it("retries only the users whose send failed", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    fetchMock.mockResolvedValueOnce(new Response("invalid", { status: 422 }));

    const first = await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(first).toMatchObject({ sent: 0, failed: 1 });

    const second = await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(second).toMatchObject({ sent: 1, failed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects an unknown announcement key", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    const other = await t.action(internal.announcements.send, { key: "not-a-real-key", dryRun: true }).catch((e) => e);
    expect(String(other)).toMatch(/Unknown announcement/);
  });

  it("pages through more users than one batch holds, and each Resend call stays within the batch limit", async () => {
    const t = harness();
    const total = ANNOUNCEMENT_BATCH_SIZE + 5;
    for (let i = 0; i < total; i++) await seedUser(t, `u${i}@example.com`);

    const result = await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    expect(result).toMatchObject({ sent: total });
    expect(sentPayloads()).toHaveLength(total);
    for (const [, init] of fetchMock.mock.calls) {
      expect((JSON.parse((init as { body: string }).body) as unknown[]).length).toBeLessThanOrEqual(100);
    }
  });

  it("pins the batch size to Resend's batch maximum", () => {
    expect(ANNOUNCEMENT_BATCH_SIZE).toBe(100);
  });
});

describe("a send that may have landed", () => {
  it("is not sent again after a network error, because Resend may have accepted it", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    fetchMock.mockRejectedValueOnce(new Error("The operation was aborted"));

    const first = await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(first).toMatchObject({ sent: 0, failed: 0, unsure: 1 });

    const second = await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(second).toMatchObject({ sent: 0, unsure: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Otherwise a dry run after a crash reads "wouldSend: 0", which looks like done.
  it("shows up in a dry run as pending, so a stranded batch is not mistaken for finished", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    fetchMock.mockRejectedValueOnce(new Error("The operation was aborted"));
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    const dry = await t.action(internal.announcements.send, { key: KEY });
    expect(dry).toMatchObject({ dryRun: true, wouldSend: 0, pending: 1 });
  });

  it("is not sent again after a 5xx", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }));

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends an idempotency key that is the same for the same batch and within Resend's 256 character limit", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    fetchMock.mockResolvedValueOnce(new Response("invalid", { status: 422 }));

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    const keys = fetchMock.mock.calls.map(([, init]) => (init as { headers: Record<string, string> }).headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
    expect(keys[0].length).toBeLessThanOrEqual(256);
  });

  it("gives a different batch a different idempotency key", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    await seedUser(t, "b@example.com");
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });

    const keys = fetchMock.mock.calls.map(([, init]) => (init as { headers: Record<string, string> }).headers["Idempotency-Key"]);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("when the unsubscribe secret is missing", () => {
  it("fails a dry run, so it cannot report a healthy count", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    vi.stubEnv("UNSUBSCRIBE_SECRET", "");

    await expect(t.action(internal.announcements.send, { key: KEY })).rejects.toThrow(/UNSUBSCRIBE_SECRET/);
  });

  it("fails a real run before claiming anyone, so nobody is stranded as pending", async () => {
    const t = harness();
    await seedUser(t, "a@example.com");
    vi.stubEnv("UNSUBSCRIBE_SECRET", "");

    await expect(t.action(internal.announcements.send, { key: KEY, dryRun: false })).rejects.toThrow(/UNSUBSCRIBE_SECRET/);
    expect(await t.run((ctx) => ctx.db.query("announcementSends").collect())).toHaveLength(0);
  });
});

describe("who is eligible", () => {
  it("skips banned users", async () => {
    const t = harness();
    await seedUser(t, "keep@example.com");
    const banned = await seedUser(t, "banned@example.com");
    await t.run((ctx) =>
      ctx.db.insert("bannedUsers", { userId: banned, email: "banned@example.com", bannedBy: "admin", bannedAt: NOW })
    );

    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["keep@example.com"]);
  });

  it("skips addresses nobody has verified, in the dry run and the real one", async () => {
    const t = harness();
    await seedUser(t, "keep@example.com");
    await seedUser(t, "unverified@example.com", false);

    expect(await t.action(internal.announcements.send, { key: KEY })).toMatchObject({ wouldSend: 1 });
    await t.action(internal.announcements.send, { key: KEY, dryRun: false });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["keep@example.com"]);
  });
});

describe("Find a product, split by whether someone has made a monitor", () => {
  const STARTED = "find-a-product-2026-11";
  const NOT_STARTED = "find-a-product-first-monitor-2026-11";

  async function seedPeople(t: T) {
    const started = await seedUser(t, "started@example.com");
    await seedUser(t, "never@example.com");
    // Made one and deleted it: still counts as having started.
    const deleted = await seedUser(t, "deleted@example.com");
    await t.run(async (ctx) => {
      await ctx.db.insert("monitorCreations", { userId: started, createdAt: NOW });
      await ctx.db.insert("monitorCreations", { userId: deleted, createdAt: NOW });
    });
    // Signed up yesterday with no monitor: mid-onboarding, so in neither audience.
    await seedUser(t, "new@example.com", true, Date.now() - 24 * 60 * 60 * 1000);
  }

  it("sends the launch email only to people who have made a monitor, and not to this week's sign-ups", async () => {
    const t = harness();
    await seedPeople(t);

    expect(await t.action(internal.announcements.send, { key: STARTED })).toMatchObject({ wouldSend: 2 });
    await t.action(internal.announcements.send, { key: STARTED, dryRun: false });
    expect(sentPayloads().map((p) => p.to[0]).sort()).toEqual(["deleted@example.com", "started@example.com"]);
  });

  it("sends the first-monitor email only to people who never made one, and not to this week's sign-ups", async () => {
    const t = harness();
    await seedPeople(t);

    expect(await t.action(internal.announcements.send, { key: NOT_STARTED })).toMatchObject({ wouldSend: 1 });
    await t.action(internal.announcements.send, { key: NOT_STARTED, dryRun: false });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["never@example.com"]);
  });

  it("links each example to Find a product with the search filled in, in the HTML and the text", async () => {
    const t = harness();
    await seedUser(t, "never@example.com");

    await t.action(internal.announcements.send, { key: NOT_STARTED, dryRun: false });

    const [p] = sentPayloads();
    expect(p.html).toContain("/dashboard?find=Nintendo%20Switch%202");
    expect(p.text).toContain("Nintendo Switch 2: https://pagealert.io/dashboard?find=Nintendo%20Switch%202");
  });
});

// Free moved from hourly checks to every 6 hours. This is the notice.
describe("Free plan moving to 6-hourly checks", () => {
  const FREE_6H = "free-plan-6h-2026-12";

  async function seedPlans(t: T) {
    const people = ["free", "lapsed", "trial", "pass", "paying"].map((name) => `${name}@example.com`);
    const [free, lapsed, trial, pass, paying] = await Promise.all(people.map((email) => seedUser(t, email)));
    await t.run(async (ctx) => {
      await ctx.db.insert("userTiers", { userId: lapsed, tier: "pro", grantUntil: Date.now() - 1000, grantSource: "admin", updatedAt: NOW });
      await ctx.db.insert("userTiers", { userId: trial, tier: "pro", grantUntil: Date.now() + DAY, grantSource: "admin", updatedAt: NOW });
      await ctx.db.insert("userTiers", { userId: pass, tier: "sprint", grantUntil: Date.now() + DAY, grantSource: "pass", updatedAt: NOW });
      await ctx.db.insert("userTiers", { userId: paying, tier: "pro", polarSubscriptionId: "sub_1", updatedAt: NOW });
    });
    const users = [free, lapsed, trial, pass, paying].map((userId, i) => ({ userId, email: people[i] }));
    return { users, free };
  }

  it("goes only to people on Free, so nobody on a trial, a pass or a subscription is told their checks got slower", async () => {
    const t = harness();
    const { users } = await seedPlans(t);

    expect(await t.query(internal.announcements.countEligible, { key: FREE_6H, users })).toMatchObject({ wouldSend: 2 });
    const claimed = await t.mutation(internal.announcements.claim, { key: FREE_6H, users });
    expect(claimed.map((u) => u.email).sort()).toEqual(["free@example.com", "lapsed@example.com"]);
  });

  it("judges the plan when it sends, so someone who bought a pass after the dry run is left out", async () => {
    const t = harness();
    const { users, free } = await seedPlans(t);
    expect(await t.query(internal.announcements.countEligible, { key: FREE_6H, users })).toMatchObject({ wouldSend: 2 });

    await t.mutation(internal.tiers.grantPass, { userId: free, tier: "sprint", days: 30, orderId: "order_1" });

    const claimed = await t.mutation(internal.announcements.claim, { key: FREE_6H, users });
    expect(claimed.map((u) => u.email)).toEqual(["lapsed@example.com"]);
  });

  // The prices are typed into the copy. A wrong one goes to every free user.
  it("names the date, the new pace and the prices the pricing page shows", () => {
    const { subject, render } = freePlan6h("Monday 11 January 2027");
    const { html, text } = render("https://example.convex.site/unsubscribe?u=1");
    const price = (slug: string) => `$${PLANS.find((p) => p.slug === slug)?.price}`;

    expect(subject).toContain("6 hours");
    for (const body of [html, text]) {
      expect(body).toContain("From Monday 11 January 2027");
      expect(body).toContain("every 6 hours instead of every hour");
      expect(body).toContain(`a one-off ${price("sprint")} for 30 days`);
      expect(body).toContain(`${price("pro")} a month`);
      expect(body).toContain("https://pagealert.io/pricing");
    }
    // The name goes under the sign-off. HTML drops a bare line break.
    expect(html).toContain("Cheers,<br>James");
    expect(text).toContain("Cheers,\nJames");
  });

  it("cannot be rendered without its date", () => {
    expect(() => freePlan6h(null).render("https://example.convex.site/unsubscribe?u=1")).toThrow(/FREE_PLAN_6H_FROM/);
  });

  // Skipped once the date is set, when there is nothing left to refuse.
  it.skipIf(FREE_PLAN_6H_FROM !== null)("refuses a dry run and a real run while its date is unset, and claims nobody", async () => {
    const t = harness();
    await seedUser(t, "free@example.com");

    await expect(t.action(internal.announcements.send, { key: FREE_6H })).rejects.toThrow(/FREE_PLAN_6H_FROM/);
    await expect(t.action(internal.announcements.send, { key: FREE_6H, dryRun: false })).rejects.toThrow(/FREE_PLAN_6H_FROM/);
    await expect(t.action(internal.announcements.send, { key: FREE_6H, testTo: "free@example.com" })).rejects.toThrow(/FREE_PLAN_6H_FROM/);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query("announcementSends").collect())).toHaveLength(0);
  });
});

describe("limit", () => {
  async function addMonitors(t: T, userId: string, count: number, status: "active" | "paused" = "active", lastMatchAt?: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("monitors", {
          userId, name: "M", url: "https://shop.test/m", prompt: "x", status, checkInterval: "1h",
          matchCount: 0, createdAt: 0, updatedAt: 0, lastMatchAt,
        });
      }
    });
  }

  // Busiest first: people near the Free monitor limit are the likeliest to upgrade.
  async function seedByActivity(t: T) {
    await addMonitors(t, await seedUser(t, "one@example.com"), 1);
    await addMonitors(t, await seedUser(t, "three@example.com"), 3);
    const paused = await seedUser(t, "paused@example.com");
    await addMonitors(t, paused, 5, "paused");
    await addMonitors(t, await seedUser(t, "two-old@example.com"), 2, "active", NOW);
    await addMonitors(t, await seedUser(t, "two-recent@example.com"), 2, "active", NOW + DAY);
    await seedUser(t, "none@example.com");
  }

  it("sends to the most active people first, and the next run picks up the next most active", async () => {
    const t = harness();
    await seedByActivity(t);

    expect(await t.action(internal.announcements.send, { key: KEY, limit: 2 })).toMatchObject({ wouldSend: 2 });
    await t.action(internal.announcements.send, { key: KEY, dryRun: false, limit: 2 });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["three@example.com", "two-recent@example.com"]);

    fetchMock.mockClear();
    await t.action(internal.announcements.send, { key: KEY, dryRun: false, limit: 2 });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["two-old@example.com", "one@example.com"]);

    fetchMock.mockClear();
    await t.action(internal.announcements.send, { key: KEY, dryRun: false, limit: 2 });
    expect(sentPayloads().map((p) => p.to[0]).sort()).toEqual(["none@example.com", "paused@example.com"]);
  });

  // slice(0, -1) keeps everyone but one, so a typo would mail the whole list at once.
  it.each([0, -1, 2.5, MAX_SEND_LIMIT + 1])("refuses limit %s before sending anything", async (limit) => {
    const t = harness();
    await seedUser(t, "a@example.com");
    await expect(t.action(internal.announcements.send, { key: KEY, dryRun: false, limit })).rejects.toThrow(/limit/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("pins the cap low enough that one run finishes inside the action time limit", () => {
    expect(MAX_SEND_LIMIT).toBe(200);
  });

  it("refuses a cursor with a limit, since a limited run always ranks everyone", async () => {
    const t = harness();
    await expect(t.action(internal.announcements.send, { key: KEY, limit: 2, cursor: "x" })).rejects.toThrow(/cursor/);
  });

  it("reports stranded pending rows in a limited dry run", async () => {
    const t = harness();
    const a = await seedUser(t, "a@example.com");
    await t.run((ctx) => ctx.db.insert("announcementSends", { key: KEY, userId: a, status: "pending", updatedAt: NOW }));
    expect(await t.action(internal.announcements.send, { key: KEY, limit: 2 })).toMatchObject({ wouldSend: 0, pending: 1 });
  });
});

describe("testTo", () => {
  it("sends the real email to that address only and leaves announcementSends alone", async () => {
    const t = harness();
    const me = await seedUser(t, "me@example.com");
    await seedUser(t, "other@example.com");

    const result = await t.action(internal.announcements.send, { key: KEY, testTo: "Me@Example.com" });

    expect(result).toMatchObject({ testSent: true });
    const payloads = sentPayloads();
    expect(payloads).toHaveLength(1);
    expect(payloads[0].to).toEqual(["me@example.com"]);
    expect(new URL(payloads[0].headers["List-Unsubscribe"].slice(1, -1)).searchParams.get("u")).toBe(me);
    expect(await t.run((ctx) => ctx.db.query("announcementSends").collect())).toHaveLength(0);
  });

  it("can be repeated, because it records nothing", async () => {
    const t = harness();
    await seedUser(t, "me@example.com");
    await t.action(internal.announcements.send, { key: KEY, testTo: "me@example.com" });
    await t.action(internal.announcements.send, { key: KEY, testTo: "me@example.com" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses an address with no account, since the unsubscribe link needs a user", async () => {
    const t = harness();
    await seedUser(t, "me@example.com");
    await expect(t.action(internal.announcements.send, { key: KEY, testTo: "nobody@example.com" })).rejects.toThrow(/No user/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("admin.sendBulkEmail", () => {
  it("skips users who opted out of product updates", async () => {
    const t = harness();
    vi.stubEnv("SUPER_ADMIN_EMAILS", "admin@example.com");
    vi.spyOn(authComponent, "safeGetAuthUser").mockResolvedValue({ email: "admin@example.com" } as never);
    const keep = await seedUser(t, "keep@example.com");
    const gone = await seedUser(t, "gone@example.com");
    await t.run((ctx) => ctx.db.insert("emailOptOuts", { userId: gone, category: "updates", optedOutAt: NOW }));

    const result = await t.action(api.admin.sendBulkEmail, { userIds: [keep, gone], subject: "Hi", body: "Hello" });

    expect(result).toMatchObject({ sent: 1 });
    expect(sentPayloads().map((p) => p.to[0])).toEqual(["keep@example.com"]);
  });
});
