/**
 * Resolve internal paths for the standalone docs app.
 *
 * On the docs subdomain, /docs/X becomes /X (we're already on docs.aivenue.dev).
 * Cross-app links get absolute URLs.
 */
export function resolveHref(path: string): string {
  // Strip /docs prefix — we're already on the docs domain
  if (path.startsWith("/docs/")) return path.slice(5);
  if (path === "/docs") return "/";

  // Cross-app links → absolute URLs
  if (path.startsWith("/blog"))
    return `https://blog.aivenue.dev${path.slice(5) || ""}`;
  if (path === "/login") return "https://aivenue.dev/login";
  if (path === "/") return "https://aivenue.dev";

  // Everything else stays as-is
  return path;
}
