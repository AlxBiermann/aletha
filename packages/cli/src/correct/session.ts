// `aletha correct session`: with consent for one run, reads one session file of a harness and
// writes what the person typed and the agent answered as the normalized session `correct
// transcript` reads (L-4, docs/architecture/correction-loop.md, "Session readers"). It opens no
// other session and no connection. It prints counts and the new file's name, never a text, the
// harness's path or id, or an error message of its input.
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import {
  CORRECTION_SNAPSHOT_PATH,
  SESSION_HARNESSES,
  TRANSCRIPT_HARNESSES,
  TRANSCRIPT_MAX_TURNS,
  TRANSCRIPT_TEXT_MAX_BYTES,
  normalizeSession,
  parseTranscriptSession,
  sessionMessages,
} from "@aletha/core";
import type { NormalizedSession, Redact, SessionHarness, TranscriptHarness } from "@aletha/core";
import { MATCH_CHARS, boundedReplace, replaceSecrets, unsafePattern } from "../evidence/index.ts";
import { namedSession } from "../usage/index.ts";
import {
  EXISTS,
  PRIVATE_CACHE,
  PrivateWriteFailure,
  UnsafePath,
  privateFile,
  publishPrivate,
} from "./private-file.ts";
import type { PrivateFile } from "./private-file.ts";
import { CorrectFailure } from "./queue.ts";
import { fsFailure, openNoFollow, privateWorkTree } from "./screen-access.ts";
import type { Git } from "./screen-access.ts";
import { privateName } from "./transcript-file.ts";

const COMMAND = "correct session";
/** The most bytes a session file may hold, unpacked: what one string of the runtime can. */
const MAX_BYTES = 256 * 1024 * 1024;

export interface SessionOptions {
  /** `--opt-in`: consent for this run. */
  readonly optIn?: boolean | undefined;
  readonly harness?: TranscriptHarness | undefined;
  /** Every `--session` given. */
  readonly session?: readonly string[] | undefined;
  readonly redact?: readonly string[] | undefined;
  readonly out?: string | undefined;
}

function refuse(refused: string, fix: string): never {
  throw new CorrectFailure([`${COMMAND}: ${refused}; nothing written`, `fix: ${fix}`]);
}

/** Why Cursor's sessions are not read, and what a person can do; looked up on 2026-12-22. */
const CURSOR = [
  "Cursor's sessions are not read: it keeps them in databases of its own and documents no format for them, nor for the transcript file it names to its hooks",
  `share the chat in Cursor (Teams and Enterprise plans) or copy its text, and write the turns that matter into ${PRIVATE_CACHE}/<name>.json yourself, in the format of docs/architecture/correction-loop.md, "Normalized session input"`,
] as const;

const FAULTS = {
  missing: [
    "there is no such session",
    "name one session of this work tree by its id or the path of its file",
  ],
  irregular: [
    "the session is no regular file",
    "name the file itself, not a link, a folder or a pipe",
  ],
  several: ["more than one session file has that id", "name the file by its path"],
  foreign: [
    "the session did not run in this work tree, or its file does not say where",
    "run the command in the work tree the session ran in",
  ],
} as const;

/** What a run was asked for, checked before anything private is opened. */
interface Asked {
  readonly harness: SessionHarness;
  readonly named: string;
  readonly patterns: readonly string[];
  readonly name: string;
}

/** The one harness whose files are read; Cursor's refusal says why its are not. */
function harnessOf({ harness }: SessionOptions): SessionHarness {
  if (harness === "cursor") refuse(...CURSOR);
  const known = SESSION_HARNESSES.find((each) => each === harness);
  return (
    known ?? refuse("no harness it reads is named", `pass --harness ${SESSION_HARNESSES.join("|")}`)
  );
}

/** The `--redact` patterns, each one the bounded replacement can use. */
function patternsOf({ redact = [] }: SessionOptions): readonly string[] {
  const bad = redact.findIndex((pattern) => pattern === "" || unsafePattern(pattern));
  if (bad === -1) return redact;
  return refuse(
    `--redact number ${String(bad + 1)} is no regular expression it can use`,
    "give a JavaScript regular expression of at most 1024 characters without a backreference",
  );
}

function asked(options: SessionOptions, excess: number): Asked {
  if (options.optIn !== true) {
    refuse(
      "no explicit consent to read a private session",
      "pass --opt-in to consent for this run only",
    );
  }
  if (excess > 0) {
    refuse(
      `${String(excess)} unexpected argument(s)`,
      "quote each value; see aletha correct session --help",
    );
  }
  const harness = harnessOf(options);
  const [named = "", ...others] = options.session ?? [];
  if (named === "" || others.length > 0) {
    refuse("--session does not name exactly one session", "read one session per run");
  }
  const patterns = patternsOf(options);
  const name = privateName(options.out, "session");
  if (typeof name !== "string") {
    refuse(
      "--out is not one basename ending in .json",
      `name the new file in ${PRIVATE_CACHE}/, e.g. --out session.json`,
    );
  }
  return { harness, named, patterns, name };
}

/** The checked new file `name` in the private cache of the work tree. */
function destination(
  place: { readonly top: string; readonly git: Git },
  name: string,
): PrivateFile {
  try {
    return privateFile(place, join(PRIVATE_CACHE, name), place.top);
  } catch (error) {
    if (!(error instanceof UnsafePath)) throw error;
    const why = error.why === EXISTS ? "exists; no file is ever replaced" : error.why;
    return refuse(
      `the file --out names ${why}`,
      `name a new file other than ${CORRECTION_SNAPSHOT_PATH}, and keep ${PRIVATE_CACHE}/ a git-ignored folder without links`,
    );
  }
}

/** The text of the session file, opened once without following a link; a compressed one unpacked. */
function sessionText(file: string): string {
  const fd = openNoFollow(file);
  try {
    const { size } = fstatSync(fd);
    if (size > MAX_BYTES || !fstatSync(fd).isFile()) throw new RangeError();
    const bytes = readFileSync(fd);
    const plain = file.endsWith(".zst")
      ? zstdDecompressSync(bytes, { maxOutputLength: MAX_BYTES })
      : bytes;
    return plain.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** The words of `text` that end before the place where the matcher's limit cuts it. */
function wholeWords(text: string): string {
  let end = MATCH_CHARS;
  while (end > 0 && !/\s/.test(text.charAt(end))) end -= 1;
  return text.slice(0, end);
}

/**
 * Replaces the secret patterns' matches, then those of `patterns`; refuses one that takes too long.
 * A turn longer than the matcher takes is cut first, before the word at that place, so that no
 * part of a match stays.
 */
function redactor(patterns: readonly string[]): Redact {
  return (text) => {
    let result = { ...replaceSecrets(text), cut: false };
    for (const [index, pattern] of patterns.entries()) {
      const cut = result.text.length > MATCH_CHARS;
      const next = boundedReplace(pattern, cut ? wholeWords(result.text) : result.text);
      if (next === null) {
        refuse(
          `--redact number ${String(index + 1)} did not finish on a turn in time`,
          "use a simpler expression, without nested repetition",
        );
      }
      result = { text: next.text, count: result.count + next.count, cut: cut || result.cut };
    }
    return result;
  };
}

function read({ harness, patterns }: Asked, file: string): NormalizedSession {
  let messages;
  try {
    messages = sessionMessages(harness, sessionText(file));
  } catch (error) {
    if (!(fsFailure(error) || error instanceof RangeError)) throw error;
    // The cause can quote the harness's path, so it stays out.
    return refuse(
      `the session file cannot be read, or takes more than ${String(MAX_BYTES)} bytes`,
      "check that you may read the file and that the harness has closed the session",
    );
  }
  const redact = redactor(patterns);
  const session = normalizeSession({ harness, session: randomUUID(), messages, redact });
  if (session === null) {
    return refuse(
      "the session holds no turn a person typed",
      'name a session you wrote in, not a subagent\'s; the versions its format was read from are in docs/architecture/correction-loop.md, "Session readers"',
    );
  }
  parseTranscriptSession(session.json);
  return session;
}

function publish(file: PrivateFile, text: string): void {
  try {
    publishPrivate(file, text);
  } catch (error) {
    if (!(error instanceof PrivateWriteFailure)) throw error;
    refuse(
      `cannot write the new file (${error.code})`,
      `make ${PRIVATE_CACHE}/ writable and run again`,
    );
  }
}

/** What was changed on the way, for stderr: only what applies. */
function notes({ cut, dropped, redacted }: NormalizedSession): string[] {
  return [
    ...(cut === 0
      ? []
      : [
          `${String(cut)} turn(s) over ${String(TRANSCRIPT_TEXT_MAX_BYTES)} bytes cut, each marked at its end`,
        ]),
    ...(dropped === 0
      ? []
      : [
          `the first ${String(dropped)} turn(s) left out: a session holds the last ${String(TRANSCRIPT_MAX_TURNS)} within its size`,
        ]),
    ...(redacted === 0
      ? []
      : [`${String(redacted)} match(es) replaced; other secrets may be left: read the file`]),
  ];
}

function session(options: SessionOptions, excess: number): void {
  const request = asked(options, excess);
  const { env } = process;
  const place = privateWorkTree(process.cwd(), env, "read a session");
  if ("refused" in place) return refuse(place.refused, place.fix);
  const file = destination(place, request.name);
  const query = { env, home: env.HOME ?? homedir(), root: place.top };
  let found;
  try {
    found = namedSession(request.harness, request.named, process.cwd(), query);
  } catch (error) {
    if (!fsFailure(error)) throw error;
    return refuse(...FAULTS.missing);
  }
  if ("fault" in found) {
    const [why, fix] = FAULTS[found.fault];
    return refuse(why, fix);
  }
  const normalized = read(request, found.file);
  publish(file, normalized.json);
  for (const note of notes(normalized)) console.error(`${COMMAND}: ${note}`);
  const { turns, humanTurns } = normalized;
  console.log(
    `${COMMAND}: ${String(turns)} turn(s), ${String(humanTurns)} of them yours, written to ${PRIVATE_CACHE}/${request.name}`,
  );
  console.log(
    `next: aletha correct transcript --opt-in --session ${request.name}, then rm ${PRIVATE_CACHE}/${request.name}`,
  );
}

/** The harnesses `--harness` takes: Cursor too, whose refusal says why. */
export const SESSION_CHOICES = TRANSCRIPT_HARNESSES;

/**
 * `aletha correct session --opt-in --harness <name> --session <file or id> [--redact <regex>]…
 * --out <name.json>`: exit 0 once the new private file is there, else 1 with a fixed text and
 * nothing written. `excess` is the count of other arguments.
 */
export function runCorrectSession(options: SessionOptions, excess = 0): number {
  try {
    session(options, excess);
    return 0;
  } catch (error) {
    if (!(error instanceof CorrectFailure)) throw error;
    for (const line of error.lines) console.error(line);
    return 1;
  }
}
