// The App's installation token for an isolated agent session (#132): the launcher on the host, the
// only process that reads the App key, mints tokens and keeps them in `token.json` in a private
// directory that the container mounts read-only at /run/trellis; inside, `app-token.mjs` reads the
// token from there (`tokenFile` in the App config) and never needs the key. The token is the App's,
// narrowed to one repository and valid for at most an hour; it is never printed, and the directory
// is removed when the session ends. Node builtins only. See docs/architecture.md, "Agent sessions".
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Where the container sees the token directory. */
export const CONTAINER_TOKEN_DIR = "/run/trellis";
export const TOKEN_FILE = "token.json";
/** The App config inside the container: `{ appId, tokenFile }`, no key. */
export const CONTAINER_CONFIG_FILE = "agent-app.json";
/**
 * The launcher's mint margin: a token is replaced once fewer than 30 minutes remain, so a reader
 * always finds at least 29, more than the ticket tools' 20-minute margin (#125).
 */
export const RENEW_MARGIN_MS = 30 * 60_000;
/** The launcher renews this long after the margin is reached, so its token source mints anew. */
const PAST_MARGIN_MS = 1_000;
/** After a failed renewal the launcher tries again this much later. */
export const RETRY_MS = 60_000;

const isText = (value) => typeof value === "string" && value !== "";
const isId = (value) => Number.isSafeInteger(value) && value > 0;

/** Field checks of `token.json`; values are never echoed. */
const FIELDS = {
  token: isText,
  expiresAt: Number.isFinite,
  slug: isText,
  installationId: isId,
  repo: (value) => isText(value) && value.includes("/"),
  appId: isId,
};

/** The text of `token.json` for a minted token (`mintToken`'s value plus `appId`). Pure. */
export function tokenFileText(minted) {
  const fields = Object.keys(FIELDS).map((key) => [key, minted[key]]);
  return `${JSON.stringify(Object.fromEntries(fields))}\n`;
}

/** Parses `token.json`, throwing with the key that is wrong and never a value. Pure. */
export function parseTokenFile(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('App token file: "(root)" must be valid JSON');
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error('App token file: "(root)" must be a JSON object');
  }
  const wrong = Object.keys(FIELDS).find((key) => !FIELDS[key](value[key]));
  if (wrong !== undefined) throw new Error(`App token file: "${wrong}" is missing or invalid`);
  return Object.fromEntries(Object.keys(FIELDS).map((key) => [key, value[key]]));
}

/**
 * A token getter over `file`: each call reads it again (the launcher renews it) and refuses a
 * token that expires within `marginMs`, so a caller never hands out one that dies mid-call.
 */
export function fileTokenSource({ file, marginMs, clock = Date.now }) {
  return async function token() {
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      throw new Error(
        `no App token file at ${file} (${error.code ?? "error"}); it exists only while the launcher's container session runs`,
        { cause: error },
      );
    }
    const value = parseTokenFile(text);
    const left = value.expiresAt - clock();
    if (left < marginMs) {
      throw new Error(
        `the App token in ${file} expires in ${Math.max(0, Math.floor(left / 60_000))} min, under the ${marginMs / 60_000}-minute margin; the launcher renews it every minute while the session runs: start the session again`,
      );
    }
    return value;
  };
}

/** The container's App config text: the App id and the token file, never a key path. Pure. */
export function containerConfigText(appId) {
  const tokenFile = `${CONTAINER_TOKEN_DIR}/${TOKEN_FILE}`;
  return `${JSON.stringify({ appId, tokenFile })}\n`;
}

/** Replaces `token.json` in `dir` in one rename, readable by the owner only. */
export function writeTokenFile(dir, minted) {
  const next = join(dir, `${TOKEN_FILE}.next`);
  writeFileSync(next, tokenFileText(minted), { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, join(dir, TOKEN_FILE));
}

/** Milliseconds until `minted` reaches the renewal margin (just past it), at least 0. */
function untilDue(minted, clock) {
  return Math.max(0, minted.expiresAt - RENEW_MARGIN_MS + PAST_MARGIN_MS - clock());
}

/** Resolves once `signal` aborts (at once when it already has). */
async function aborted(signal) {
  if (!signal.aborted) await once(signal, "abort");
}

/**
 * The launcher's side: a private directory (mode 700) under `parent` with the container's App
 * config and `token.json` from `tokens()` (a `tokenSource` with `RENEW_MARGIN_MS`). When the
 * token reaches that margin (its own deadline, from `expiresAt`) the launcher asks `tokens()`
 * again and rewrites the file; a failed renewal, or one that brings no new token, is reported or
 * skipped and tried again `retryMs` later. `renew()` does one renewal now and says whether it
 * wrote a new token; `stop()` ends the renewals (`running` settles) and removes the directory.
 */
export async function startTokenFile({
  tokens,
  stderr,
  parent = tmpdir(),
  clock = Date.now,
  retryMs = RETRY_MS,
}) {
  const dir = mkdtempSync(join(parent, "trellis-agent-token-"));
  chmodSync(dir, 0o700);
  let current;
  try {
    current = await tokens();
    writeTokenFile(dir, current);
    const config = join(dir, CONTAINER_CONFIG_FILE);
    writeFileSync(config, containerConfigText(current.appId), { mode: 0o600 });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  const stop = new AbortController();
  const renew = async () => {
    try {
      const next = await tokens();
      const fresh = next.expiresAt !== current.expiresAt;
      if (fresh && !stop.signal.aborted) writeTokenFile(dir, next);
      current = next;
      return fresh;
    } catch (error) {
      stderr.write(`agent-session: renewing the App token failed: ${error.message}\n`);
      return false;
    }
  };
  const renewals = async () => {
    let wait = untilDue(current, clock);
    while (!stop.signal.aborted) {
      await aborted(AbortSignal.any([stop.signal, AbortSignal.timeout(wait)]));
      if (stop.signal.aborted) return;
      wait = (await renew()) ? untilDue(current, clock) : retryMs;
    }
  };
  const running = renewals();
  return {
    dir,
    renew,
    running,
    stop() {
      stop.abort();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
