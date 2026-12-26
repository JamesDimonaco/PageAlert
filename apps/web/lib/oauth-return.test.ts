import { expect, test } from "vitest";
import { connectLinkExpired, describeReturn } from "./oauth-return";

// An app picks its own name, so this line is all that tells a user who is really asking.
test.each([
  ["https://claude.ai/api/mcp/auth_callback", "claude.ai"],
  ["http://localhost:49338/callback", "an app on this computer (localhost:49338)"],
  ["http://127.0.0.1:5000/callback", "an app on this computer (127.0.0.1:5000)"],
  // Any installed app can claim a scheme, so its host must not read as a website.
  ["evil://claude.ai/callback", "an app on this device (evil://claude.ai/callback)"],
  ["cursor://anysphere.cursor-mcp/oauth/callback", "an app on this device (cursor://anysphere.cursor-mcp/oauth/callback)"],
  ["com.evil.app:/callback", "an app on this device (com.evil.app:/callback)"],
  // The user must see the real host, not what comes before the @.
  ["https://claude.ai@evil.example/cb", "evil.example"],
  ["not a url", "an unknown address"],
  [null, "an unknown address"],
])("%s returns to %s", (uri, shown) => {
  expect(describeReturn(uri)).toBe(shown);
});

// The server refuses even a right password once the link is too old, so the page has to say why.
test("a connect link expires just after its own deadline, as it does on the server", () => {
  const link = (query: string) => new URLSearchParams(query);
  expect(connectLinkExpired(link("exp=1000"), 1_000_000)).toBe(false);
  expect(connectLinkExpired(link("exp=1000"), 1_000_001)).toBe(true);
  expect(connectLinkExpired(link("next=/dashboard"), 1_000_001)).toBe(false);
});
