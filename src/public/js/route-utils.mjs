/**
 * Normalise a browser pathname to its page name.
 * Supports both Netlify's extensionless routes and direct .html URLs.
 * Treats the site root or an empty path as the index page.
 */
export function normalizePageRoute(pathname) {
  const trimmedPath = String(pathname || "").replace(/\/+$/, "");
  const lastSegment = trimmedPath.split("/").pop() || "index";
  return lastSegment.replace(/\.html$/i, "").toLowerCase();
}
