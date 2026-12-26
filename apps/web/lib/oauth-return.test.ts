import { expect, test } from "vitest";
import { describeReturn } from "./oauth-return";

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
