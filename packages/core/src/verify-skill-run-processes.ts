import { z } from "zod";

/**
 * What a `trellis verify doctor|drive` run leaves in each of its temp dirs, so that
 * `trellis verify cleanup` can later tell whether the run still runs and which process groups it
 * started, and the rule that decides what cleanup may stop and remove. A process is identified by
 * its PID together with its start time (`ps` `lstart`), never by its PID alone: a PID is reused
 * once its process is gone.
 */

/** The prefix of every temp dir of a run (and of `drive.mjs`'s own dirs). */
export const VERIFY_TEMP_PREFIX = "trellis-verify-";
/** File in each temp dir holding the PID of the process that owns it (as in `drive.mjs`). */
export const VERIFY_OWNER_MARKER = ".trellis-verify-pid";
/** The run's process record next to the marker: owner, skill and the process groups it started. */
export const VERIFY_PROCESS_RECORD = ".trellis-verify-processes.json";

const pidSchema = z.number().int().positive();
/** `ps` `lstart` with blanks collapsed; null when `ps` could not tell, which never matches. */
const startedSchema = z.string().min(1).nullable();

const verifyProcessRecordSchema = z.strictObject({
  schema: z.literal(1),
  /** Real path of the skill folder the run ran. */
  skill: z.string().min(1),
  /** The CLI process that runs the run; its PID is also the owner marker's content. */
  owner: z.strictObject({ pid: pidSchema, started: startedSchema }),
  /** Every process group the run started, each by its leader (PID = group id). */
  groups: z.array(z.strictObject({ pgid: pidSchema, started: startedSchema, command: z.string() })),
});

export type VerifyProcessRecord = z.infer<typeof verifyProcessRecordSchema>;
export type VerifyRecordedGroup = VerifyProcessRecord["groups"][number];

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

/** A `trellis-verify-*` folder directly in the temp dir, with the texts cleanup reads. */
export interface VerifyLeftoverCandidate {
  /** The folder's name in the temp dir. */
  readonly name: string;
  /** The owner marker's text; null without one. */
  readonly marker: string | null;
  /** The process record's text; null without one. */
  readonly record: string | null;
}

/** What `trellis verify cleanup` stops and removes, sorted by folder, then group. */
interface VerifyCleanupPlan {
  readonly stop: readonly { dir: string; pgid: number; command: string }[];
  readonly remove: readonly string[];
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
 * What cleanup may do with the leftovers of runs of `skill`, given the process table: a folder
 * without the owner marker, without a valid process record, of another skill, or whose marker
 * does not name the record's owner is never touched; one whose owner still runs stays. Of the
 * others, every recorded group whose leader is still the recorded process is stopped, and the
 * folder is removed. A group whose leader is gone or is another process now is left alone: its
 * group id alone does not prove it is the one the run started.
 */
export function verifyCleanupPlan(
  candidates: readonly VerifyLeftoverCandidate[],
  table: ReadonlyMap<number, VerifyProcessEntry>,
  skill: string,
): VerifyCleanupPlan {
  const stop: { dir: string; pgid: number; command: string }[] = [];
  const remove: string[] = [];
  const sorted = [...candidates].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const candidate of sorted) {
    if (!candidate.name.startsWith(VERIFY_TEMP_PREFIX)) continue;
    const run = runOf(candidate, skill);
    if (run === null || ownerRuns(table, run.owner)) continue;
    const seen = new Set<number>();
    for (const group of run.groups) {
      if (seen.has(group.pgid) || !leaderRuns(table, group)) continue;
      seen.add(group.pgid);
      stop.push({ dir: candidate.name, pgid: group.pgid, command: group.command });
    }
    remove.push(candidate.name);
  }
  return { stop, remove };
}

/** The process record of a run as written into its temp dirs. */
export function verifyProcessRecord(
  skill: string,
  owner: VerifyProcessRecord["owner"],
  groups: readonly VerifyRecordedGroup[],
): string {
  const record: VerifyProcessRecord = { schema: 1, skill, owner, groups: [...groups] };
  return `${JSON.stringify(record, null, 2)}\n`;
}
