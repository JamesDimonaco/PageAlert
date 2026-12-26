/**
 * Where this site lives. Convex issues OAuth tokens for its own SITE_URL, so
 * the two have to match. Never read it from the request: a caller picks the
 * Host header.
 */
export function siteUrl(): string {
  return process.env.SITE_URL ?? "https://pagealert.io";
}
