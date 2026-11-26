import { z } from "zod";
import { DRIVE_NAME } from "./video-chapters.ts";

/**
 * What an `aletha verify doctor|drive` run leaves in each of its temp dirs, so that
 * `aletha verify cleanup` can later tell whether the run still runs, which process groups it
 * started and which browser session it opened, and the rule that decides what cleanup may stop,
 * close and remove. A process is identified by its PID together with its start time (`ps`
 * `lstart`), never by its PID alone: a PID is reused once its process is gone.
 */

/** The prefix of every temp dir of a run (and of `drive.mjs`'s own dirs). */
export const VERIFY_TEMP_PREFIX = "aletha-verify-";
/** File in each temp dir holding the PID of the process that owns it (as in `drive.mjs`). */
export const VERIFY_OWNER_MARKER = ".aletha-verify-pid";
/** The run's process record next to the marker: owner, skill, process groups and session. */
export const VERIFY_PROCESS_RECORD = ".aletha-verify-processes.json";

const pidSchema = z.number().int().positive();
/** `ps` `lstart` with blanks collapsed; null when `ps` could not tell, which never matches. */
const startedSchema = z.string().min(1).nullable();

/**
 * The browser session a drive opened through `aletha drive web`: its name and the absolute folder
 * its `drive web` calls ran in, where `aletha drive web close --session <name>` reaches it again.
 * Its daemon is started by the Playwright CLI in a process group of its own, so no recorded group
 * holds it.
 */
const sessionSchema = z.strictObject({
  name: z.string().regex(DRIVE_NAME),
  cwd: z.string().regex(/^\//),
});

const verifyProcessRecordSchema = z.strictObject({
  schema: z.literal(1),
  /** Real path of the skill folder the run ran. */
  skill: z.string().min(1),
  /** The CLI process that runs the run; its PID is also the owner marker's content. */
  owner: z.strictObject({ pid: pidSchema, started: startedSchema }),
  /** Every process group the run started, each by its leader (PID = group id). */
  groups: z.array(z.strictObject({ pgid: pidSchema, started: startedSchema, command: z.string() })),
  /**
   * The session, written before the run's first `drive web` call; null before it and in every
   * other dir of the run. A record of a CLI before #523 has none.
   */
  session: sessionSchema.nullable().optional(),
});

export type VerifyProcessRecord = z.infer<typeof verifyProcessRecordSchema>;
export type VerifyRecordedGroup = VerifyProcessRecord["groups"][number];
export type VerifyRecordedSession = z.infer<typeof sessionSchema>;

/** One line of the process table: a process, its group, whether it is a zombie, its start. */
export interface VerifyProcessEntry {
  readonly pid: number;
  readonly pgid: number;
  /** A zombie, or exiting (`E` on macOS, `X` on Linux): it runs no more. */
  readonly zombie: boolean;
  readonly started: string;
}

/** The `ps` columns `parseVerifyProcessTable` reads, in this order. */
export const VERIFY_PS_COLUMNS = "pid=,pgid=,stat=,lstart=";

/**
 * The process table from the output of `ps -o pid=,pgid=,stat=,lstart=` (run with `LC_ALL=C` and
 * `TZ=UTC`, so the start time reads the same in every call), keyed by PID. A line that does not
 * parse is skipped.
 */
export function parseVerifyProcessTable(text: string): Map<number, VerifyProcessEntry> {
  const table = new Map<number, VerifyProcessEntry>();
  for (const line of text.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S.*?)\s*$/.exec(line);
    if (match === null) continue;
    const [, pid = "", pgid = "", stat = "", started = ""] = match;
    table.set(Number(pid), {
      pid: Number(pid),
      pgid: Number(pgid),
      zombie: /^[ZEX]/.test(stat),
      started: started.replace(/\s+/g, " "),
    });
  }
  return table;
}

/** An `aletha-verify-*` folder directly in the temp dir, with the texts cleanup reads. */
export interface VerifyLeftoverCandidate {
  /** The folder's name in the temp dir. */
  readonly name: string;
  /** The owner marker's text; null without one. */
  readonly marker: string | null;
  /** The process record's text; null without one. */
  readonly record: string | null;
}

/** What `aletha verify cleanup` stops, closes and removes, sorted by folder, then group. */
export interface VerifyCleanupPlan {
  readonly stop: { dir: string; pgid: number; command: string }[];
  readonly close: { dir: string; session: VerifyRecordedSession }[];
  readonly remove: string[];
}

/**
 * Seconds two readings of one process's start time may differ. Linux's `ps` derives `lstart`
 * from the boot time in `/proc/stat`, whole seconds that move when the clock is stepped, so the
 * same process can read a second apart; a PID is not reused within seconds.
 */
const START_TOLERANCE_SECONDS = 2;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An `lstart` (`Tue Nov 24 10:00:00 2026`, UTC) in seconds since the epoch; null if not one. */
function startSeconds(started: string): number | null {
  const match = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/.exec(started);
  if (match === null) return null;
  const [, month = "", day, hours, minutes, seconds, year] = match;
  const index = MONTHS.indexOf(month);
  if (index < 0) return null;
  const time = [year, day, hours, minutes, seconds].map(Number);
  const [y = 0, d = 0, h = 0, m = 0, s = 0] = time;
  return Date.UTC(y, index, d, h, m, s) / 1000;
}

/** Whether two `lstart` readings name the same moment, within `START_TOLERANCE_SECONDS`. */
function sameStart(a: string, b: string): boolean {
  const [first, second] = [startSeconds(a), startSeconds(b)];
  if (first === null || second === null) return a === b;
  return Math.abs(first - second) <= START_TOLERANCE_SECONDS;
}

/** The candidate's record when it is a run of `skill` whose marker names the record's owner. */
function runOf(candidate: VerifyLeftoverCandidate, skill: string): VerifyProcessRecord | null {
  const marker = candidate.marker?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(marker) || candidate.record === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.record);
  } catch {
    return null;
  }
  const record = verifyProcessRecordSchema.safeParse(parsed);
  if (!record.success) return null;
  const { data } = record;
  return data.skill === skill && data.owner.pid === Number(marker) ? data : null;
}

/** The owner still runs: its PID is a live process and, when recorded, started at that time. */
function ownerRuns(
  table: ReadonlyMap<number, VerifyProcessEntry>,
  owner: VerifyProcessRecord["owner"],
): boolean {
  const entry = table.get(owner.pid);
  if (entry === undefined || entry.zombie) return false;
  return owner.started === null || sameStart(entry.started, owner.started);
}

/** The group's leader is still the recorded process: same PID, group and start time. */
function leaderRuns(
  table: ReadonlyMap<number, VerifyProcessEntry>,
  group: VerifyRecordedGroup,
): boolean {
  const entry = table.get(group.pgid);
  if (entry === undefined || entry.zombie || group.started === null) return false;
  return entry.pgid === group.pgid && sameStart(entry.started, group.started);
}

/**
 * Adds what a run that is no more left in `dir` to `plan`: every recorded group whose leader is
 * still the recorded process, the recorded session unless an earlier folder named it, the folder.
 */
function planRun(
  plan: VerifyCleanupPlan,
  dir: string,
  run: VerifyProcessRecord,
  table: ReadonlyMap<number, VerifyProcessEntry>,
): void {
  const seen = new Set<number>();
  for (const group of run.groups) {
    if (seen.has(group.pgid) || !leaderRuns(table, group)) continue;
    seen.add(group.pgid);
    plan.stop.push({ dir, pgid: group.pgid, command: group.command });
  }
  const session = run.session ?? null;
  const named =
    session !== null &&
    plan.close.some(
      ({ session: other }) => other.name === session.name && other.cwd === session.cwd,
    );
  if (session !== null && !named) plan.close.push({ dir, session });
  plan.remove.push(dir);
}

/**
 * What cleanup may do with the leftovers of runs of `skill`, given the process table: a folder
 * without the owner marker, without a valid process record, of another skill, or whose marker
 * does not name the record's owner is never touched; one whose owner still runs stays. Of the
 * others, every recorded group whose leader is still the recorded process is stopped, the
 * recorded browser session is closed, and the folder is removed. A group whose leader is gone or
 * is another process now is left alone: its group id alone does not prove it is the one the run
 * started. Only a session a record names is ever closed, never one found by its name's look.
 */
export function verifyCleanupPlan(
  candidates: readonly VerifyLeftoverCandidate[],
  table: ReadonlyMap<number, VerifyProcessEntry>,
  skill: string,
): VerifyCleanupPlan {
  const plan: VerifyCleanupPlan = { stop: [], close: [], remove: [] };
  const sorted = [...candidates].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const candidate of sorted) {
    if (!candidate.name.startsWith(VERIFY_TEMP_PREFIX)) continue;
    const run = runOf(candidate, skill);
    if (run === null || ownerRuns(table, run.owner)) continue;
    planRun(plan, candidate.name, run, table);
  }
  return plan;
}

/** The process record of a run as written into its temp dirs; `session` once it is in use. */
export function verifyProcessRecord(
  skill: string,
  owner: VerifyProcessRecord["owner"],
  groups: readonly VerifyRecordedGroup[],
  session: VerifyRecordedSession | null = null,
): string {
  const record: VerifyProcessRecord = { schema: 1, skill, owner, groups: [...groups], session };
  return `${JSON.stringify(record, null, 2)}\n`;
}
