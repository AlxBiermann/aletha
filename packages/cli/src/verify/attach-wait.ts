import { httpGet, openSocket } from "./attach-http.ts";
import { DriveWebError } from "./failure.ts";

// Waits until a Chromium-based app has a window, over the Chrome DevTools Protocol and on an
// event: `GET <endpoint>/json/version` names the browser's DevTools socket, and on that socket
// `Target.setDiscoverTargets` reports every existing and every new target as
// `Target.targetCreated`. The deadline is an `AbortSignal.timeout`; nothing here sleeps or polls.

/** The id of the one request this module sends. */
const DISCOVER_ID = 1;
const DISCOVER = JSON.stringify({
  id: DISCOVER_ID,
  method: "Target.setDiscoverTargets",
  params: { discover: true },
});

/** The app whose window is awaited: its endpoint and the seconds it has. */
interface Awaited {
  readonly endpoint: string;
  readonly seconds: number;
}

/** The refusal of an endpoint that answers, but not as Chromium's DevTools do. */
function notDevTools(endpoint: string, what: string): DriveWebError {
  return new DriveWebError(
    `${endpoint} is not a DevTools endpoint: ${what}; pass the port the app was started with (--remote-debugging-port)`,
  );
}

/** The refusal once the deadline passed, wherever the wait stood by then. */
function noWindow({ endpoint, seconds }: Awaited): DriveWebError {
  return new DriveWebError(`the app at ${endpoint} opened no window within ${String(seconds)} s`);
}

/** `value[key]` when `value` is an object, else `undefined`. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** `text` parsed as JSON, or `undefined` when it is none. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Status and body of `GET <endpoint>/json/version`; a redirect is not followed. */
async function versionOf(
  app: Awaited,
  signal: AbortSignal,
): Promise<{ status: number; body: string }> {
  const { endpoint } = app;
  try {
    return await httpGet(`${endpoint}/json/version`, signal);
  } catch {
    if (signal.aborted) throw noWindow(app);
    throw new DriveWebError(
      `nothing answers at ${endpoint}; start the app with --remote-debugging-port=${new URL(endpoint).port} first`,
    );
  }
}

/**
 * The browser's DevTools socket as `/json/version` names it. It must be a `ws:` URL on the
 * endpoint's own host and port, so the loopback rule holds for the socket as well.
 */
async function browserSocket(app: Awaited, signal: AbortSignal): Promise<string> {
  const { endpoint } = app;
  const { status, body } = await versionOf(app, signal);
  if (status !== 200) throw notDevTools(endpoint, `GET /json/version answered ${String(status)}`);
  const { host } = new URL(endpoint);
  const named = field(parseJson(body), "webSocketDebuggerUrl");
  const socket = typeof named === "string" && URL.canParse(named) ? new URL(named) : undefined;
  if (socket?.protocol !== "ws:" || socket.host !== host) {
    throw notDevTools(endpoint, `GET /json/version names no webSocketDebuggerUrl at ws://${host}`);
  }
  return socket.href;
}

/** What one DevTools message means for the wait. */
type Meaning = "page" | "refused" | "other";

/** A page target that was created, a refused discovery (or no JSON at all), or anything else. */
function meaningOf(text: string): Meaning {
  const message = parseJson(text);
  if (typeof message !== "object" || message === null) return "refused";
  if (field(message, "id") === DISCOVER_ID) return "error" in message ? "refused" : "other";
  const created = field(message, "method") === "Target.targetCreated";
  const type = field(field(field(message, "params"), "targetInfo"), "type");
  return created && type === "page" ? "page" : "other";
}

/** How the wait ends: `resolve` on a page target, `reject` with the refusal of anything else. */
interface Settle {
  readonly resolve: () => void;
  readonly reject: (error: DriveWebError) => void;
}

/**
 * Opens the browser's DevTools socket, asks for target discovery and settles on the first of: a
 * page target, existing or new; `signal` aborting; the socket failing (no upgrade, or more bytes
 * than a target event holds); a refused discovery; the socket ending after it opened (the app
 * quit). Returns the function that drops the socket.
 */
function watchTargets(
  socketUrl: string,
  app: Awaited,
  signal: AbortSignal,
  settle: Settle,
): () => void {
  const { endpoint } = app;
  const { resolve, reject } = settle;
  const expired = () => {
    reject(noWindow(app));
  };
  if (signal.aborted) expired();
  signal.addEventListener("abort", expired, { once: true });
  return openSocket(socketUrl, signal, {
    opened: (send) => {
      send(DISCOVER);
    },
    message: (text) => {
      const meaning = meaningOf(text);
      if (meaning === "page") resolve();
      if (meaning === "refused") {
        reject(notDevTools(endpoint, "it refused Target.setDiscoverTargets"));
      }
    },
    ended: (end) => {
      reject(
        end === "closed"
          ? new DriveWebError(
              `the app at ${endpoint} closed its DevTools connection before it opened a window; start it again`,
            )
          : notDevTools(endpoint, "its DevTools socket failed"),
      );
    },
  });
}

/** Resolves when the browser at `socketUrl` reports a page target; drops the socket either way. */
function pageTarget(socketUrl: string, app: Awaited, signal: AbortSignal): Promise<void> {
  const socket = { drop: (): void => undefined };
  // The executor form: `Promise.withResolvers` is ES2024, beyond the packages' `lib`.
  const found = new Promise<void>((resolve, reject) => {
    socket.drop = watchTargets(socketUrl, app, signal, { resolve, reject });
  });
  return found.finally(() => {
    socket.drop();
  });
}

/**
 * Waits until the app at `endpoint` (validated: `http://<loopback host>:<port>`) has a window, at
 * most `seconds`, and resolves to the URL of the browser's DevTools socket there. Playwright's
 * `attach` fails on an app without a window (`Target.createTarget: Not supported` in Electron)
 * and leaves a session behind.
 */
export async function windowOpened(endpoint: string, seconds: number): Promise<string> {
  const app = { endpoint, seconds };
  const signal = AbortSignal.timeout(seconds * 1000);
  const socketUrl = await browserSocket(app, signal);
  await pageTarget(socketUrl, app, signal);
  return socketUrl;
}
