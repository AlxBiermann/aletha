import { request } from "node:http";
import { request as requestTls } from "node:https";
import { cookiesFor, isSecretHeader, storeCookies } from "@aletha/core";
import type { Cookie } from "@aletha/core";
import { DriveError } from "./failure.ts";

/** The hosts `drive http` reaches without `--allow-origin`: this machine only, as `attach`. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
/** The most bytes of a body that are read; a longer answer is refused instead of buffered. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const REDIRECTS = [301, 302, 303, 307, 308];

/** A request, ready to be sent: every placeholder filled, every header name in lower case. */
export interface HttpRequest {
  readonly method: string;
  readonly url: URL;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string | null;
  /** The origins of `--allow-origin`. */
  readonly origins: readonly string[];
  readonly secretHeaders: readonly string[];
  /** Whether a redirect is followed (within the allowed origins) or is the answer itself. */
  readonly follow: boolean;
  readonly timeout: number;
}

/** The last answer, with the cookies the session holds after it. */
export interface HttpReply {
  readonly status: number;
  readonly reason: string;
  /** In the order received, names in lower case. */
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Buffer;
  readonly cookies: readonly Cookie[];
}

/** Refuses a URL `drive http` must not reach; no connection is made. */
export function checkTarget(url: URL, origins: readonly string[], what: string): void {
  if (url.username !== "" || url.password !== "") {
    throw new DriveError(
      `${what} holds a user name or password; send them with --header "Authorization: …"`,
    );
  }
  if (LOOPBACK_HOSTS.includes(url.hostname) || origins.includes(url.origin)) return;
  throw new DriveError(
    `${what} is at ${url.origin}, not on this machine (127.0.0.1, localhost or [::1]); pass --allow-origin ${url.origin} if the test may reach it`,
  );
}

type Answer = Omit<HttpReply, "cookies">;

/** The headers of an answer as pairs, a repeated one as often as it came. */
function pairs(raw: readonly string[]): [string, string][] {
  return raw.flatMap((name, index) =>
    index % 2 === 0 ? [[name.toLowerCase(), raw[index + 1] ?? ""] as [string, string]] : [],
  );
}

/**
 * Sends one request and reads the whole answer. `node:http` without an agent uses no proxy setting
 * and follows no redirect.
 */
function exchange(
  { method, url, body }: HttpRequest,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Answer> {
  const send = url.protocol === "https:" ? requestTls : request;
  return new Promise((resolve, reject) => {
    const call = send(url, { method, headers, agent: false, signal }, (response) => {
      const chunks: Buffer[] = [];
      let held = 0;
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        held += chunk.length;
        if (held > MAX_BODY_BYTES) call.destroy(new DriveError("the body is above 4 MiB"));
      });
      response.on("error", reject);
      response.on("close", () => {
        reject(new Error("the connection closed before the answer was complete"));
      });
      response.on("end", () => {
        const { statusCode: status = 0, statusMessage: reason = "", rawHeaders } = response;
        resolve({ status, reason, headers: pairs(rawHeaders), body: Buffer.concat(chunks) });
      });
    });
    call.on("error", reject);
    call.end(body ?? undefined);
  });
}

/** The request's headers with the cookies the session holds for its URL. */
function sentHeaders(sent: HttpRequest, cookies: readonly Cookie[]): Record<string, string> {
  const own = Object.fromEntries(sent.headers);
  const jar = cookiesFor(cookies, sent.url).map(({ name, value }) => `${name}=${value}`);
  const cookie = [...(own.cookie === undefined ? [] : [own.cookie]), ...jar].join("; ");
  const body = sent.body === null ? {} : { "content-length": String(Buffer.byteLength(sent.body)) };
  return { ...own, ...body, ...(cookie === "" ? {} : { cookie }) };
}

/**
 * The request a redirect asks for, as browsers send it: a `303`, and a `301` or `302` after a
 * `POST`, becomes a `GET` without its body. To another origin no secret header goes along.
 */
function redirected(sent: HttpRequest, status: number, location: string): HttpRequest {
  if (!URL.canParse(location, sent.url)) {
    throw new DriveError(
      `the redirect ${String(status)} names no URL (${JSON.stringify(location)})`,
    );
  }
  const url = new URL(location, sent.url);
  checkTarget(url, sent.origins, `the redirect ${String(status)}`);
  const kept =
    url.origin === sent.url.origin
      ? [...sent.headers]
      : [...sent.headers].filter(([name]) => !isSecretHeader(name, sent.secretHeaders));
  const toGet =
    (status === 303 && sent.method !== "HEAD") ||
    ((status === 301 || status === 302) && sent.method === "POST");
  if (!toGet) return { ...sent, url, headers: new Map(kept) };
  const headers = new Map(kept.filter(([name]) => name !== "content-type"));
  return { ...sent, url, method: "GET", body: null, headers };
}

/** Why a request got no answer, in one line. */
function noAnswer(error: unknown, { url, timeout }: HttpRequest): DriveError {
  if (error instanceof DriveError) return error;
  const { name, message, code } = error as Error & { code?: string };
  if (name === "AbortError" || name === "TimeoutError") {
    return new DriveError(`${url.origin} did not answer within ${String(timeout)} s`);
  }
  if (code === "ECONNREFUSED") {
    return new DriveError(`nothing listens at ${url.origin}; start the app first`);
  }
  return new DriveError(
    `no answer from ${url.origin}: ${message === "" ? (code ?? name) : message}`,
  );
}

/** Sends the request, follows its redirects and keeps every cookie on the way. */
export async function sendRequest(
  sent: HttpRequest,
  cookies: readonly Cookie[],
  now: number,
): Promise<HttpReply> {
  const signal = AbortSignal.timeout(sent.timeout * 1000);
  let current = sent;
  let jar = cookies;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops += 1) {
    const step = current;
    const answer = await exchange(step, sentHeaders(step, jar), signal).catch((error: unknown) => {
      throw noAnswer(error, step);
    });
    const set = answer.headers.filter(([name]) => name === "set-cookie").map(([, value]) => value);
    jar = storeCookies(jar, step.url, set, now);
    const location = answer.headers.find(([name]) => name === "location")?.[1];
    const ends = !sent.follow || !REDIRECTS.includes(answer.status) || location === undefined;
    if (ends) return { ...answer, cookies: jar };
    current = redirected(step, answer.status, location);
  }
  throw new DriveError(`more than ${String(MAX_REDIRECTS)} redirects from ${sent.url.origin}`);
}
