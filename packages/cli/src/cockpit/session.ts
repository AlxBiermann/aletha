import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

// Who may talk to the running cockpit (docs/architecture/cockpit.md, "Threats of a loopback
// server"). Everything here is random, lives in this process and ends with it.

const COOKIE = "aletha_cockpit";
const BYTES = 32;

const random = () => randomBytes(BYTES).toString("base64url");
const digest = (text: string) => createHash("sha256").update(text, "utf8").digest();

/** Whether `given` is `secret`, in a time that says nothing about either. */
const matches = (given: string, secret: string) => timingSafeEqual(digest(given), digest(secret));

/** Every value of the cookie: a server on another port may have set one of the same name. */
function cookieValues(header: string | undefined): string[] {
  return (header ?? "").split(";").flatMap((pair) => {
    const [name = "", ...value] = pair.trim().split("=");
    return name === COOKIE ? [value.join("=")] : [];
  });
}

/** The one session of a cockpit at `origin` (`http://127.0.0.1:<port>`). */
export class CockpitSession {
  /** The random path every page of the session is below; no other port learns it. */
  readonly path = `/${random()}`;
  /** What every form of the session carries. */
  readonly formToken = random();
  readonly #origin: string;
  readonly #cookie = random();
  #key: string | null = random();

  constructor(origin: string) {
    this.#origin = origin;
  }

  /** The address that opens the session, once. */
  get address(): string {
    return `${this.#origin}/${this.#key ?? ""}`;
  }

  /**
   * Whether `request` names exactly this address as its `Host`, once: a page of a foreign name that
   * resolves to 127.0.0.1 sends its own.
   */
  isAddressed(request: IncomingMessage): boolean {
    const hosts = request.headersDistinct.host ?? [];
    return hosts.length === 1 && `http://${hosts[0] ?? ""}` === this.#origin;
  }

  /** The `Set-Cookie` that opens the session when `path` is its key, which is spent then; or null. */
  open(path: string): string | null {
    if (this.#key === null || !matches(path, `/${this.#key}`)) return null;
    this.#key = null;
    return `${COOKIE}=${this.#cookie}; Path=${this.path}; HttpOnly; SameSite=Strict`;
  }

  /** Whether `request` comes from the browser that opened the session, for a page below its path. */
  holds(request: IncomingMessage): boolean {
    const [, base = ""] = (request.url ?? "").split("/", 2);
    const known = cookieValues(request.headers.cookie).some((value) =>
      matches(value, this.#cookie),
    );
    return matches(`/${base}`, this.path) && known;
  }

  /** Whether a form with the session token `given` was sent by a page of this very origin. */
  sentByOwnPage(request: IncomingMessage, given: string): boolean {
    const origins = request.headersDistinct.origin ?? [];
    return origins.length === 1 && origins[0] === this.#origin && matches(given, this.formToken);
  }
}
