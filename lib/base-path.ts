/**
 * Public path prefix for Pages and for predca.app at the site root.
 * Unset keeps the historical default. An explicit "" or "/" is the root:
 * no basePath and no assetPrefix. A set path loses its trailing slash.
 */

export const DEFAULT_PUBLIC_BASE_PATH = "/prestocks-dca-noir";

export function publicBasePath(raw?: string): string {
  if (raw === undefined) return DEFAULT_PUBLIC_BASE_PATH;
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "/") return "";
  return trimmed.replace(/\/+$/, "");
}

/** Build-time `NEXT_PUBLIC_BASE_PATH`, with the root rule above. */
export function appBasePath(): string {
  return publicBasePath(process.env.NEXT_PUBLIC_BASE_PATH);
}

/** Absolute path under the public prefix, always with a trailing slash. */
export function withBasePath(leaf: string): string {
  const base = appBasePath();
  const path = leaf.startsWith("/") ? leaf : `/${leaf}`;
  const joined = `${base}${path}`;
  return joined.endsWith("/") ? joined : `${joined}/`;
}
