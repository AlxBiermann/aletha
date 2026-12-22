import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import type { AddressInfo } from "node:net";
import { FORM_TOKEN_FIELD, checkApiUrl } from "@aletha/core";
import type { Outcome } from "@aletha/core";
import { GithubFailure, githubToken } from "../github/index.ts";
import { workTreeTop } from "../local/index.ts";
import { fetchContext } from "./fetch.ts";
import type { OpenFetchContext } from "./fetch.ts";
import { formOf, media, page, redirect, refusal, send } from "./reply.ts";
import type { Reply } from "./reply.ts";
import { CockpitFailure, guarded } from "./repository.ts";
import { recordSample, refetch, review, toQueue } from "./serve-actions.ts";
import type { Running } from "./serve-actions.ts";
import { levelsPage, outcomePage, pullPage, queuePage, routesOf, shown } from "./serve-pages.ts";
import type { RefreshKind } from "./serve-pages.ts";
import { mediaRoots } from "./review.ts";
import { CockpitSession } from "./session.ts";

// `aletha cockpit serve`: the cockpit on this machine, for the one browser that opened the printed
// address. docs/architecture/cockpit.md holds its rules and the threats they answer.

const COMMAND = "cockpit serve";
const HOST = "127.0.0.1";
/** Ports below need a privileged user, and a browser leaves 80 out of the `Host` it sends. */
const PORT_MIN = 1024;
const PORT_MAX = 65_535;

export interface ServeOptions {
  readonly port?: string;
  readonly apiUrl: string;
  readonly media: readonly string[];
}

/** A cockpit that runs. */
export interface Cockpit {
  /** The address with the key that opens its one session. */
  readonly address: string;
  readonly close: () => Promise<void>;
  /** The review that is on its way to GitHub; null without one. */
  readonly sending: () => string | null;
}

const portOf = (port: string | undefined): number => {
  if (port === undefined) return 0;
  const number = /^\d{4,5}$/.test(port) ? Number(port) : 0;
  if (number >= PORT_MIN && number <= PORT_MAX) return number;
  throw new CockpitFailure([
    `${COMMAND}: --port must be a whole number from ${String(PORT_MIN)} to ${String(PORT_MAX)}, got "${port}"`,
  ]);
};

/** The page `render` gives, or a page that says why it cannot be shown. */
function shownPage(running: Running, render: () => string | null, again: RefreshKind): Reply {
  const result = shown(running, () => render() ?? "");
  if ("value" in result && result.value !== "") return page(result.value);
  const missing = "value" in result;
  const outcome: Outcome = {
    good: false,
    label: "Not shown",
    heading: missing ? "It does not wait for a person" : "This page cannot be shown",
    lines:
      "value" in result
        ? ["It was judged, closed or never in the queue of this snapshot."]
        : result,
    code: null,
    next: [toQueue(running)],
  };
  return page(outcomePage(running, outcome, again), missing ? 404 : 500);
}

/** A route for reading: its pattern, and what it answers to what the pattern caught; null: nothing. */
interface Route {
  readonly path: RegExp;
  readonly answer: (
    running: Running,
    caught: readonly string[],
    request: IncomingMessage,
  ) => Reply | null;
}

const ROUTES: readonly Route[] = [
  {
    path: /^\/queue$/,
    answer: (running) => shownPage(running, () => queuePage(running), "open"),
  },
  {
    path: /^\/overview$/,
    answer: (running) => shownPage(running, () => levelsPage(running), "merged"),
  },
  {
    path: /^\/pull\/([1-9]\d{0,9})$/,
    answer: (running, [number]) =>
      shownPage(running, () => pullPage(running, Number(number)), "open"),
  },
  {
    path: /^\/outcome\/(\d{1,6})$/,
    answer: ({ outcomes }, [index]) => {
      const text = outcomes[Number(index)];
      return text === undefined ? null : page(text);
    },
  },
  {
    path: /^\/media\/(\d+-[0-9a-f]{40})\/(\d{1,4})$/,
    answer: ({ shelf }, [head = "", index], request) => {
      const file = shelf.get(head)?.[Number(index)];
      return file === undefined ? null : media(request, file.type, file.bytes);
    },
  },
];

/** The route `below` the session's path, for reading. Nothing here changes anything. */
function read(running: Running, request: IncomingMessage, below: string): Reply {
  for (const { path, answer: reply } of ROUTES) {
    const caught = path.exec(below);
    const found = caught === null ? null : reply(running, caught.slice(1), request);
    if (found !== null) return found;
  }
  return refusal(404, "there is no such page");
}

/** What the form `below` the session's path does, once every form before it is done. */
function act(running: Running, form: URLSearchParams, below: string): Promise<Reply> {
  const pull = /^\/review\/([1-9]\d{0,9})$/.exec(below)?.[1];
  return inTurn(running, async () => {
    if (below === "/sample") return recordSample(running, form);
    if (!running.signed) return refusal(403, "the cockpit was started without a token");
    if (below === "/fetch") return refetch(running, form);
    if (pull !== undefined) return review(running, Number(pull), form);
    return refusal(404, "there is no such form");
  });
}

/** The answer to the form that `request` carries: read and checked before it waits for its turn. */
async function change(running: Running, request: IncomingMessage, below: string): Promise<Reply> {
  const form = await formOf(request);
  const token = form?.get(FORM_TOKEN_FIELD) ?? "";
  if (form === null || !running.session.sentByOwnPage(request, token)) {
    return refusal(403, "this form was not sent by a page of this cockpit");
  }
  return act(running, form, below);
}

/** `work` once every form before it is done. */
function inTurn(running: Running, work: () => Promise<Reply>): Promise<Reply> {
  const turn = running.last.then(work);
  running.last = turn.catch(() => null);
  return turn;
}

async function answer(running: Running, request: IncomingMessage): Promise<Reply> {
  const { session } = running;
  const { method, url = "" } = request;
  if (!session.isAddressed(request))
    return refusal(421, "this is not the address it was started at");
  if (method !== "GET" && method !== "POST") return refusal(405, "only GET and POST");
  const opened = method === "GET" ? session.open(url) : null;
  if (opened !== null) return redirect(routesOf(running).queue, { "set-cookie": opened });
  if (!session.holds(request)) {
    return refusal(403, "no session: open the address the terminal printed; it works once");
  }
  const below = url.slice(session.path.length);
  if (method === "GET") return read(running, request, below);
  return change(running, request, below);
}

/** `reply` with the token blanked out wherever a text might carry it. */
function blanked(reply: Reply, token: string): Reply {
  if (token === "" || typeof reply.body !== "string") return reply;
  return { ...reply, body: reply.body.replaceAll(token, "***") };
}

/** Listens on loopback alone, on `port` or a free one. */
async function listening(server: Server, port: number): Promise<string> {
  server.listen(port, HOST);
  try {
    await once(server, "listening");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CockpitFailure([`${COMMAND}: cannot listen on port ${String(port)}: ${reason}`]);
  }
  return `http://${HOST}:${String((server.address() as AddressInfo).port)}`;
}

/** The reviewer's token; empty without one, and then the cockpit only shows. */
function tokenIn({ env }: OpenFetchContext): string {
  try {
    return githubToken(env, { command: COMMAND, userAgent: COMMAND, access: "" });
  } catch (error) {
    if (!(error instanceof GithubFailure)) throw error;
    return "";
  }
}

/**
 * `context` with calls to GitHub that end once `stop` is aborted. A write has no deadline of its
 * own (`GithubApi` never sends one twice), and one that is on its way is waited for: its answer
 * says what came of it.
 */
function until(stop: AbortSignal, context: OpenFetchContext): OpenFetchContext {
  return {
    ...context,
    wait: (ms) => (stop.aborted ? Promise.resolve() : context.wait(ms)),
    fetch: (url, init) => {
      const { signal } = init;
      if (signal === undefined || signal === null) return context.fetch(url, init);
      return context.fetch(url, { ...init, signal: AbortSignal.any([signal, stop]) });
    },
  };
}

/** Starts the cockpit of the repository around `context.cwd`; refuses with a `CockpitFailure`. */
export async function startCockpit(
  options: ServeOptions,
  context: OpenFetchContext = fetchContext(),
): Promise<Cockpit> {
  const port = portOf(options.port);
  const api = checkApiUrl(options.apiUrl);
  if ("problem" in api) throw new CockpitFailure([`${COMMAND}: ${api.problem}`]);
  const root = workTreeTop(context.cwd);
  mediaRoots(options.media, root, context.cwd);
  const token = tokenIn(context);
  const stop = new AbortController();
  const server = createServer();
  const session = new CockpitSession(await listening(server, port));
  const running: Running = {
    session,
    context: until(stop.signal, context),
    stop: stop.signal,
    sending: null,
    root,
    apiUrl: options.apiUrl,
    mediaFolders: options.media,
    signed: token !== "",
    shelf: new Map(),
    own: [],
    memo: new Map(),
    outcomes: [],
    last: Promise.resolve(),
  };
  const failed = (error: unknown): Reply => {
    const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
    context.error(token === "" ? text : text.replaceAll(token, "***"));
    return refusal(500, "it failed; the terminal says why");
  };
  server.on("request", (request, response) => {
    void answer(running, request)
      .catch(failed)
      .then((reply) => {
        send(response, blanked(reply, token));
      });
  });
  const close = async () => {
    stop.abort();
    await running.last;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  };
  return { address: session.address, close, sending: () => running.sending };
}

/** The signals that end the cockpit. */
const ENDS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
/** A signal this soon after the first is the same Ctrl-C: npm passes on what its child got as well. */
const REPEAT_MS = 1000;

/** The process a cockpit runs in; a test gives its own. */
export interface Terminal {
  readonly on: (signal: NodeJS.Signals, listener: () => void) => unknown;
  readonly now: () => number;
  /** Ends the process at once. */
  readonly exit: (code: number) => void;
}

const TERMINAL: Terminal = {
  on: (signal, listener) => process.on(signal, listener),
  now: () => performance.now(),
  exit: (code) => process.exit(code),
};

/**
 * Resolves on the first signal: the cockpit then waits for a review on its way, `sending`. One that a
 * person sends after it ends the process, and says what is not known.
 */
export function interrupted(
  { on, now, exit }: Terminal,
  log: (line: string) => void,
  sending: () => string | null,
): Promise<void> {
  let since: number | null = null;
  return new Promise((resolve) => {
    const signalled = () => {
      const review = sending();
      if (since === null) {
        since = now();
        if (review !== null) log(`cockpit: waiting for GitHub's answer to the ${review}`);
        resolve();
      } else if (now() - since > REPEAT_MS) {
        if (review !== null) log(`cockpit: nobody knows whether GitHub has the ${review}`);
        exit(1);
      }
    };
    for (const signal of ENDS) on(signal, signalled);
  });
}

/** `aletha cockpit serve`: serves until Ctrl-C; returns the exit code. */
export async function runServe(
  options: ServeOptions,
  context: OpenFetchContext = fetchContext(),
): Promise<number> {
  let cockpit: Cockpit | undefined;
  const stop = interrupted(TERMINAL, context.log, () => cockpit?.sending() ?? null);
  try {
    cockpit = await startCockpit(options, context);
  } catch (error) {
    return guarded(context, () => {
      throw error;
    });
  }
  context.log(`cockpit: ${cockpit.address}`);
  context.log("The address opens one session in one browser and is spent then. Ctrl-C ends it.");
  if (tokenIn(context) === "") {
    context.log("No GITHUB_TOKEN or GH_TOKEN: it shows what was fetched, and sends nothing.");
  }
  await stop;
  await cockpit.close();
  context.log("cockpit: ended");
  return 0;
}
