import { z } from "zod";

/** The cookies one `drive http` session holds. Kept per host, as a client keeps them. */
export const cookieSchema = z.strictObject({
  host: z.string().min(1),
  name: z.string().min(1),
  value: z.string(),
  path: z.string().regex(/^\//),
});

export type Cookie = z.infer<typeof cookieSchema>;

/** The directory of a request path, a cookie's path when the answer names none (RFC 6265, 5.1.4). */
function defaultPath(pathname: string): string {
  const end = pathname.lastIndexOf("/");
  return end <= 0 ? "/" : pathname.slice(0, end);
}

/** The attributes of a `Set-Cookie` line after its first part, names in lower case. */
function attributes(parts: readonly string[]): Map<string, string> {
  return new Map(
    parts.map((part) => {
      const at = part.indexOf("=");
      const name = at === -1 ? part : part.slice(0, at);
      return [name.trim().toLowerCase(), at === -1 ? "" : part.slice(at + 1).trim()];
    }),
  );
}

/** Whether the attributes end the cookie at `now` (milliseconds); `Max-Age` wins over `Expires`. */
function expired(given: ReadonlyMap<string, string>, now: number): boolean {
  const maxAge = given.get("max-age");
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) return Number(maxAge) <= 0;
  const expires = given.get("expires");
  return expires !== undefined && Date.parse(expires) <= now;
}

/**
 * The jar after an answer from `url` with these `Set-Cookie` lines: a cookie of the same host, name
 * and path is replaced, an expired one removed. `Domain`, `Secure`, `HttpOnly` and `SameSite` are
 * not read: a cookie goes back to the host that set it, and to no other.
 */
export function storeCookies(
  jar: readonly Cookie[],
  url: URL,
  setCookie: readonly string[],
  now: number,
): Cookie[] {
  let cookies = [...jar];
  for (const line of setCookie) {
    const [pair = "", ...rest] = line.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, Math.max(at, 0)).trim();
    if (name === "") continue;
    const given = attributes(rest);
    const named = given.get("path");
    const path = named?.startsWith("/") === true ? named : defaultPath(url.pathname);
    const cookie = { host: url.hostname, name, value: pair.slice(at + 1).trim(), path };
    cookies = cookies.filter(
      (kept) => kept.host !== cookie.host || kept.name !== name || kept.path !== path,
    );
    if (!expired(given, now)) cookies.push(cookie);
  }
  return cookies;
}

function pathMatches(pathname: string, path: string): boolean {
  if (!pathname.startsWith(path)) return false;
  return pathname.length === path.length || path.endsWith("/") || pathname[path.length] === "/";
}

/** The cookies a request to `url` sends, those with the longest path first. */
export function cookiesFor(jar: readonly Cookie[], url: URL): Cookie[] {
  return jar
    .filter(({ host, path }) => host === url.hostname && pathMatches(url.pathname, path))
    .sort((a, b) => b.path.length - a.path.length);
}
