import { connect } from "node:net";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { parseTtyReply, parseTtyState } from "@aletha/core";
import type { TtyEnded, TtyReply, TtyState } from "@aletha/core";
import { readState, removeState } from "./drive-state.ts";
import { DriveError } from "./failure.ts";
import { parseReply } from "./playwright.ts";

/** What `tty-holder.mjs` keeps in the session's folder. */
const STATE_FILE = "tty-state.json";
const SOCKET = "tty.sock";

/** A call the holder answers. */
export type TtyRequest =
  | { readonly action: "screen" | "close" }
  | { readonly action: "write"; readonly text: string }
  | { readonly action: "key"; readonly normal: string; readonly application: string }
  | { readonly action: "resize"; readonly cols: number; readonly rows: number }
  | { readonly action: "wait"; readonly pattern: string; readonly ms: number }
  | { readonly action: "end"; readonly ms: number };

/** A session as one call sees it: its name and its folder. */
export interface TtySession {
  readonly name: string;
  readonly out: string;
}

/**
 * Connects from inside the session's folder: a socket's path is limited to about 100 bytes, which
 * the folder of a session easily exceeds. `connect` reads the path before it returns.
 */
function connectIn(out: string): ReturnType<typeof connect> {
  const cwd = process.cwd();
  process.chdir(out);
  try {
    return connect(SOCKET);
  } finally {
    process.chdir(cwd);
  }
}

/** The holder's answer; null when none runs, or when it left before it answered. */
function ask(out: string, request: TtyRequest): Promise<TtyReply | null> {
  return new Promise((resolve) => {
    const socket = connectIn(out);
    let text = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
    socket.on("error", () => {
      resolve(null);
    });
    socket.on("close", () => {
      resolve(parseTtyReply(parseReply(text)));
    });
    socket.end(JSON.stringify(request));
  });
}

function stateOf({ name, out }: TtySession): TtyState | null {
  const repair = `run \`aletha drive tty close --session ${name}\``;
  return readState(out, STATE_FILE, parseTtyState, repair);
}

/** What a finished command left answers a call as the holder would have. */
function answerEnded(ended: TtyEnded, request: TtyRequest): TtyReply {
  const { screen } = ended;
  if (request.action === "wait") {
    const matches = new RegExp(request.pattern, "mu").test(screen.lines.join("\n"));
    return { ok: matches, screen, ended };
  }
  return { ok: request.action === "screen" || request.action === "end", screen, ended };
}

/** Sends one call to the session; refused when none is open. */
export async function callSession(session: TtySession, request: TtyRequest): Promise<TtyReply> {
  const state = stateOf(session);
  if (state?.ended) return answerEnded(state.ended, request);
  const reply = state === null ? null : await ask(session.out, request);
  if (reply !== null) return reply;
  const ended = stateOf(session)?.ended;
  if (ended) return answerEnded(ended, request);
  throw new DriveError(
    `session "${session.name}" is not open; run \`aletha drive tty start --session ${session.name} -- <command>\``,
  );
}

/** Ends the session: its command and every process of its terminal. True when it was open. */
export async function closeSession({ name, out }: TtySession): Promise<boolean> {
  const state = stateOf({ name, out });
  if (state === null) return false;
  if (state.ended === null) await ask(out, { action: "close" });
  rmSync(join(out, SOCKET), { force: true });
  removeState(out, STATE_FILE);
  return true;
}
