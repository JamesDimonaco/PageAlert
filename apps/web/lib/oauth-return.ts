/**
 * Where an AI app's sign-in sends the browser, in words for the approval page.
 * Only a website is shown by its bare host. Any installed app can claim a
 * scheme like `evil://claude.ai`, so those show the whole address.
 */
export function describeReturn(redirectUri: string | null): string {
  if (!redirectUri || !URL.canParse(redirectUri)) return "an unknown address";
  const { protocol, host, hostname } = new URL(redirectUri);
  if (protocol === "https:") return host;
  if (protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]")) {
    return `an app on this computer (${host})`;
  }
  return `an app on this device (${redirectUri})`;
}

/**
 * Better Auth gives a connect link 10 minutes, then refuses every sign-in from
 * that page, even with the right password.
 */
export function connectLinkExpired(params: URLSearchParams, now: number): boolean {
  return params.has("exp") && Number(params.get("exp")) * 1000 < now;
}
