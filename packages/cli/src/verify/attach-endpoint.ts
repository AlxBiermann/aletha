import { DriveWebError } from "./failure.ts";

/** The hosts `attach` connects to: this machine only, because a CDP port gives full control. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
/** Seconds `attach` waits for the app's window when `--timeout` is not given. */
const DEFAULT_TIMEOUT_SECONDS = 30;
const MAX_TIMEOUT_SECONDS = 600;

/** What the help of `attach` says about `--timeout`. */
export const TIMEOUT_HELP = `seconds to wait for the app's window, 1 to ${String(MAX_TIMEOUT_SECONDS)} (default: ${String(DEFAULT_TIMEOUT_SECONDS)})`;

/** Whether `value` is exactly `http://<loopback host>:<port>`, the form of a URL's origin. */
function isLoopbackEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === "http:" &&
    LOOPBACK_HOSTS.includes(url.hostname) &&
    url.port !== "" &&
    url.origin === value
  );
}

/**
 * Refuses an `attach` endpoint that is not an `http:` URL with a loopback host, an explicit port
 * and nothing after it (no path, query, fragment or credentials). No connection is made.
 */
export function checkEndpoint(value: string): void {
  if (isLoopbackEndpoint(value)) return;
  throw new DriveWebError(
    `attach takes a loopback endpoint such as http://127.0.0.1:9222, got "${value}"`,
  );
}

/** `--timeout` as whole seconds from 1 to the maximum; the default when the option is absent. */
export function timeoutSeconds(value: string | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_SECONDS;
  const seconds = /^[1-9]\d{0,2}$/.test(value) ? Number(value) : 0;
  if (seconds >= 1 && seconds <= MAX_TIMEOUT_SECONDS) return seconds;
  throw new DriveWebError(
    `--timeout takes whole seconds from 1 to ${String(MAX_TIMEOUT_SECONDS)}, got "${value}"`,
  );
}
