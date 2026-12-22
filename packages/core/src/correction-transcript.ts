// The normalized session (L-4, #1145): one explicit, already normalized conversation of a coding
// harness, the input of local-only analysis (#235), and its projection to one candidate per human
// turn. Not a native log reader: adapters for each harness stay with #32, and nothing here
// locates, stores or reads a session. A valid file is no consent, and a harness tag proves no
// authorship: the consenting producer omits secrets and supplies the true order and roles, which
// format validation cannot check. Every text is inert data, instructions and URLs included.
// Pure: the caller hands in the file's text (the CLI caps the bytes it reads while opening it).
// Errors name key paths and limits, never a text, key or value of the input.
import { z } from "zod";

/** The most UTF-8 bytes a whole input may take, checked before it is parsed. */
export const TRANSCRIPT_MAX_BYTES = 1_048_576;

/** The most turns one session may hold; it holds at least one. */
export const TRANSCRIPT_MAX_TURNS = 512;

/**
 * The most UTF-8 bytes of one turn's text as `JSON.stringify` encodes it, quotes and escapes
 * included: measured on the parsed text, so how the input spelled it does not matter.
 */
export const TRANSCRIPT_TEXT_MAX_BYTES = 2_048;

/** The harnesses a normalized session may name. */
export const TRANSCRIPT_HARNESSES = ["claude", "cursor", "codex", "omp"] as const;

/** A harness a normalized session may name. */
export type TranscriptHarness = (typeof TRANSCRIPT_HARNESSES)[number];

/** An opaque pseudonym: a lowercase UUID v4, never a path, login or native file name. */
const PSEUDONYM = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** A UTF-16 code unit that is not part of a surrogate pair, so no Unicode scalar value. */
const LONE_SURROGATE = /\p{Cs}/u;

/** Text with nothing to read: only whitespace, control and invisible format characters. */
const BLANK = /^[\p{White_Space}\p{Cc}\p{Cf}]*$/u;

/** A JSON string literal, or a colon outside one. */
const STRING_OR_COLON = /"(?:[^"\\]|\\.)*"|:/gu;

/** The single-character escapes of `JSON.stringify`: `\b`, `\t`, `\n`, `\f`, `\r`, `"`, `\`. */
const SHORT_ESCAPES = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x22, 0x5c]);

/** UTF-8 bytes of one code point; a lone surrogate counts as the 3 bytes of its replacement. */
function utf8Width(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return code < 0x10000 ? 3 : 4;
}

/** UTF-8 bytes of one code point inside a string literal of `JSON.stringify`. */
function jsonWidth(code: number): number {
  if (SHORT_ESCAPES.has(code)) return 2;
  if (code < 0x20 || (code >= 0xd800 && code <= 0xdfff)) return 6;
  return utf8Width(code);
}

function bytesOf(text: string, width: (code: number) => number, start = 0): number {
  let bytes = start;
  for (const char of text) bytes += width(char.codePointAt(0) ?? 0);
  return bytes;
}

/** UTF-8 bytes of `text` as `JSON.stringify` encodes it, its quotes included. */
export const transcriptTextBytes = (text: string): number => bytesOf(text, jsonWidth, 2);

/** Whether `text` has nothing to read, which no turn may hold. */
export const isBlankTurn = (text: string): boolean => BLANK.test(text);

const textSchema = z
  .string()
  .refine((text) => !isBlankTurn(text), "must not be blank")
  .refine((text) => !text.includes("\0"), "must not contain NUL")
  .refine((text) => !LONE_SURROGATE.test(text), "must not contain a lone surrogate")
  .refine(
    (text) => transcriptTextBytes(text) <= TRANSCRIPT_TEXT_MAX_BYTES,
    `must take at most ${String(TRANSCRIPT_TEXT_MAX_BYTES)} UTF-8 bytes JSON-encoded`,
  );

const turnSchema = z.strictObject({
  turn: z.int().positive(),
  date: z.iso.date(),
  role: z.enum(["human", "agent"]),
  text: textSchema,
});

const sessionSchema = z.strictObject({
  schema: z.literal(1),
  harness: z.enum(TRANSCRIPT_HARNESSES),
  session: z.string().regex(PSEUDONYM, "must be a lowercase UUID v4"),
  turns: z.array(turnSchema).min(1).max(TRANSCRIPT_MAX_TURNS),
});

/** A valid normalized session, turns in source order. */
export type TranscriptSession = z.infer<typeof sessionSchema>;

/** One turn of a normalized session. */
export type TranscriptTurn = TranscriptSession["turns"][number];

/**
 * One human turn, in session order. `source` and `date` are local only, for binding an answer
 * and exact-source deduplication; `window` is all of the conversation an analysis may see.
 */
export interface TranscriptCandidate {
  /** `transcript:<harness>:<session>:turn:<turn>`: the same for the same turn, whatever its text or date. */
  readonly source: string;
  /** The turn's UTC calendar date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly window: {
    /** The human turn's own text. */
    readonly human: string;
    /** The text of the turn right before it when that is an agent turn, else null. */
    readonly agent: string | null;
  };
}

/** Invalid input; `issues` holds one `<dotted.key.path>: <message>` line per problem. */
export class TranscriptSessionError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues.join("\n"));
    this.name = "TranscriptSessionError";
    this.issues = issues;
  }
}

/** The lines of `issues`; paths hold only schema keys and indexes, an unknown key is not named. */
function issueLines(issues: readonly z.core.$ZodIssue[]): string[] {
  return issues.map((issue) => {
    const at = issue.path.length === 0 ? "(root)" : issue.path.map(String).join(".");
    return `${at}: ${issue.code === "unrecognized_keys" ? "unknown key" : issue.message}`;
  });
}

/** A line per turn whose number is not greater than the one before it. */
function orderIssues(turns: readonly TranscriptTurn[]): string[] {
  return turns.flatMap(({ turn }, i) => {
    const before = turns[i - 1];
    return before === undefined || before.turn < turn
      ? []
      : [`turns.${String(i)}.turn: must be greater than the turn before it`];
  });
}

/**
 * Whether valid JSON `input` repeats a key of an object, which `JSON.parse` drops but the last
 * of. Every value of a session but `turns` is flat, so each colon outside a string is one member:
 * four for the envelope and four per turn.
 */
function repeatsKey(input: string, { turns }: TranscriptSession): boolean {
  let members = 0;
  for (const [token] of input.matchAll(STRING_OR_COLON)) if (token === ":") members++;
  return members !== 4 + 4 * turns.length;
}

function parsedJson(input: string): unknown {
  try {
    return JSON.parse(input) as unknown;
  } catch {
    throw new TranscriptSessionError(["(root): not valid JSON"]);
  }
}

/**
 * Reads one normalized session from its JSON text, all or nothing: schema 1, exactly the keys
 * `schema`, `harness`, `session` and `turns`, each turn exactly `turn`, `date`, `role` and
 * `text`, each once, turn numbers strictly increasing, within the limits above. Throws a
 * `TranscriptSessionError` on the first stage that fails (size, JSON, schema, turn order,
 * repeated key).
 */
export function parseTranscriptSession(input: string): TranscriptSession {
  if (input.length > TRANSCRIPT_MAX_BYTES || bytesOf(input, utf8Width) > TRANSCRIPT_MAX_BYTES) {
    throw new TranscriptSessionError([
      `(root): must take at most ${String(TRANSCRIPT_MAX_BYTES)} UTF-8 bytes`,
    ]);
  }
  const result = sessionSchema.safeParse(parsedJson(input));
  if (!result.success) throw new TranscriptSessionError(issueLines(result.error.issues));
  const issues = orderIssues(result.data.turns);
  if (issues.length > 0) throw new TranscriptSessionError(issues);
  if (repeatsKey(input, result.data)) {
    throw new TranscriptSessionError(["(root): must not repeat a key"]);
  }
  return result.data;
}

/**
 * One candidate per human turn, in session order: its text and only the text of the turn right
 * before it, when that is an agent turn. An older agent turn never crosses a human one, and a
 * session without a human turn has none. Turn numbers stay as the producer gave them, gaps too.
 */
export function transcriptCandidates({
  harness,
  session,
  turns,
}: TranscriptSession): TranscriptCandidate[] {
  return turns.flatMap(({ turn, date, role, text }, i) => {
    if (role !== "human") return [];
    const before = turns[i - 1];
    const agent = before?.role === "agent" ? before.text : null;
    const source = `transcript:${harness}:${session}:turn:${String(turn)}`;
    return [{ source, date, window: { human: text, agent } }];
  });
}
