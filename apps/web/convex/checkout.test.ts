/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import betterAuthSchema from "./betterAuth/schema";
import schema from "./schema";

const SITE = "https://pagealert.test";

// Read when betterAuth/auth.ts loads, so they are set before any import.
vi.hoisted(() => {
  Object.assign(process.env, {
    SITE_URL: "https://pagealert.test",
    CONVEX_SITE_URL: "https://pagealert.test",
    BETTER_AUTH_SECRET: "a-test-secret-that-is-long-enough-to-use",
    POLAR_ACCESS_TOKEN: "polar-test-token",
    POLAR_PRO_PRODUCT_ID: "prod_pro",
  });
});

const modules = import.meta.glob("./**/*.*s");
const betterAuthModules = import.meta.glob("./betterAuth/**/*.*s");

/** Sign-up looks its new user up in Polar. */
const CUSTOMER = {
  id: "cus_1", type: "individual", email: "a@example.com", email_verified: false, name: null, external_id: null,
  created_at: "2026-01-01T00:00:00Z", modified_at: null, deleted_at: null, metadata: {}, billing_address: null,
  tax_id: null, organization_id: "org_1", avatar_url: "",
};

/** The body of every checkout Polar was asked to create. */
const checkouts: Record<string, unknown>[] = [];

beforeEach(() => {
  checkouts.length = 0;
  vi.stubGlobal("fetch", async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/v1/checkouts/") checkouts.push(await request.json());
    if (request.method === "GET") return Response.json({ items: [CUSTOMER], pagination: { total_count: 1, max_page: 1 } });
    if (request.method === "PATCH") return Response.json(CUSTOMER);
    return Response.json({ detail: "not a real Polar" }, { status: 500 });
  });
});
afterEach(() => vi.unstubAllGlobals());

async function signedInCheckout() {
  const t = convexTest(schema, modules);
  t.registerComponent("betterAuth", betterAuthSchema, betterAuthModules);
  const post = (path: string, body: unknown, cookie = "") =>
    t.fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: SITE, cookie },
      body: JSON.stringify(body),
    });
  await post("/sign-up/email", { name: "A Person", email: "a@example.com", password: "correct horse battery" });
  const signIn = await post("/sign-in/email", { email: "a@example.com", password: "correct horse battery" });
  expect(signIn.status).toBe(200);
  const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return (body: unknown) => post("/checkout", body, cookie);
}

test("a plan's slug opens a checkout for that plan's product", async () => {
  const checkout = await signedInCheckout();
  await checkout({ slug: "pro" });
  expect(checkouts).toEqual([expect.objectContaining({ products: ["prod_pro"] })]);
});

test.each([
  ["discount", { slug: "pro", discountId: "7a1b2c3d-0000-4000-8000-000000000000" }],
  ["return page", { slug: "pro", successUrl: "https://example.com" }],
  ["products", { products: ["prod_other"] }],
  ["nothing", {}],
])("a checkout takes only a plan: a request naming %s is refused", async (_, body) => {
  const checkout = await signedInCheckout();
  expect((await checkout(body)).status).toBe(400);
  expect(checkouts).toEqual([]);
});
