import { z } from "zod";
import { cookieSchema } from "./http-cookies.ts";

// What the drivers of `aletha drive` keep in a session's output folder between two calls. Each
// parser gives null for anything another version or another program wrote.

/** The parser of `schema`: the value, or null when it does not fit. */
function parser<T>(schema: z.ZodType<T>): (value: unknown) => T | null {
  return (value) => schema.safeParse(value).data ?? null;
}

const httpStateSchema = z.strictObject({
  schema: z.literal(1),
  cookies: z.array(cookieSchema),
  /** What `--save` and `--save-secret` kept; a secret value never reaches an output. */
  saved: z.array(z.strictObject({ name: z.string(), value: z.unknown(), secret: z.boolean() })),
});

/** `drive http`: the session's cookies and saved values. */
export type HttpState = z.infer<typeof httpStateSchema>;
export const parseHttpState = parser(httpStateSchema);

const dbSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("sqlite"), file: z.string() }),
  z.strictObject({
    kind: z.literal("postgres"),
    /** The variable that holds the URL; its value is never kept, printed or passed on. */
    env: z.string(),
    /** The hosts of `--allow-host`. */
    hosts: z.array(z.string()),
  }),
]);

/** Where `drive db` reads: a SQLite file, or the variable that holds a PostgreSQL URL. */
export type DbSource = z.infer<typeof dbSourceSchema>;

const dbSnapshotSchema = z.strictObject({
  schema: z.literal(1),
  source: dbSourceSchema,
  tables: z.array(
    z.strictObject({
      name: z.string(),
      /** The columns of its primary key. */
      key: z.array(z.string()).min(1),
      rows: z.array(z.record(z.string(), z.unknown())),
    }),
  ),
});

/** `drive db snapshot`: the rows of tables at one moment. */
export type DbSnapshot = z.infer<typeof dbSnapshotSchema>;
export const parseDbSnapshot = parser(dbSnapshotSchema);

const ttyScreenSchema = z.strictObject({
  /** One text per row, without trailing blanks. */
  lines: z.array(z.string()),
  /** Counted from 1. */
  cursor: z.strictObject({ row: z.number(), column: z.number() }),
  cols: z.number(),
  rows: z.number(),
  /** The program shows a full-screen view (the alternate screen). */
  alternate: z.boolean(),
});

/** The visible screen of a terminal. */
export type TtyScreen = z.infer<typeof ttyScreenSchema>;

const ttyEndedSchema = z.strictObject({ code: z.number().nullable(), screen: ttyScreenSchema });

/** How a command ended: its exit code (null when its terminal was taken away), the last screen. */
export type TtyEnded = z.infer<typeof ttyEndedSchema>;

const ttyStateSchema = z.strictObject({
  schema: z.literal(1),
  /** The process that holds the terminal. */
  pid: z.number(),
  command: z.array(z.string()),
  /**
   * What the terminal runs in, for a close after its holder is gone: its device, and the shell that
   * leads its processes with its start time (`ps` `lstart`; null when it ended before it was read).
   */
  terminal: z.strictObject({
    device: z.string(),
    shell: z.number().int().min(2),
    started: z.string().nullable(),
  }),
  ended: ttyEndedSchema.nullable(),
});

/** `drive tty`: the terminal of a session, written by its holder. */
export type TtyState = z.infer<typeof ttyStateSchema>;
export const parseTtyState = parser(ttyStateSchema);

const mobileStateSchema = z.strictObject({
  schema: z.literal(1),
  /** The device `adb` knows it by, chosen at `attach`. */
  serial: z.string(),
  /** The app `launch` started last, and the device's clock then: `logs` shows what came after. */
  app: z.strictObject({ id: z.string(), launchedAt: z.string() }).nullable(),
  /** Every app `launch` started: `close` stops them all. */
  started: z.array(z.string()),
  /** By ref of the last snapshot, what tells its element again. */
  refs: z.record(z.string(), z.string()),
  /** A recording that runs on the device: its process there. */
  video: z.strictObject({ name: z.string(), pid: z.number().int().min(2) }).nullable(),
});

/** `drive mobile`: the device of a session. */
export type MobileState = z.infer<typeof mobileStateSchema>;
export const parseMobileState = parser(mobileStateSchema);

const ttyReplySchema = z.strictObject({
  ok: z.boolean(),
  screen: ttyScreenSchema.optional(),
  ended: ttyEndedSchema.nullable().optional(),
});

/** What the holder of a terminal answers a call. */
export type TtyReply = z.infer<typeof ttyReplySchema>;
export const parseTtyReply = parser(ttyReplySchema);
