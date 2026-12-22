import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_OWNER_MARKER,
  VERIFY_PROCESS_RECORD,
  VERIFY_TEMP_PREFIX,
  verifyProcessRecord,
} from "@aletha/core";
import type {
  VerifyProcessRecord,
  VerifyRecordedGroup,
  VerifyRecordedSession,
  VerifySessionDriver,
} from "@aletha/core";
import type { RunResources } from "./process.ts";
import { startTime } from "./ps.ts";

/**
 * The temp dirs of one run and its process record. Every dir gets the record (the skill, the
 * owner: this process with its start time, a drive's session) and then the owner marker; the
 * first dir made for a process group also lists every group the run started, rewritten as each
 * one is spawned, and names each driver of the session once a call is about to use it, so
 * `aletha verify cleanup` can stop and close them after the CLI was killed, and never closes the
 * session while this run still runs. All are removed at the run's end
 * (`RunResources.removeTempDirs`).
 */
export class RunDirs {
  readonly #skill: string;
  readonly #resources: RunResources;
  readonly #groups: VerifyRecordedGroup[] = [];
  /** The run's session with the drivers used so far (null for `doctor`). */
  #session: VerifyRecordedSession | null;
  #owner: VerifyProcessRecord["owner"] | null = null;
  #processDir: string | null = null;
  /** The record could not be written once already; the run failed for it then. */
  #unrecorded = false;

  constructor(
    skill: string,
    resources: RunResources,
    session: VerifyRecordedSession | null = null,
  ) {
    this.#skill = skill;
    this.#resources = resources;
    this.#session = session;
  }

  /**
   * A new `aletha-verify-*` dir with the process record and the owner marker, both readable and
   * writable by this user only, as `aletha verify cleanup` requires.
   */
  make(): string {
    const dir = mkdtempSync(join(tmpdir(), VERIFY_TEMP_PREFIX));
    this.#resources.tempDirs.push(dir);
    this.#write(dir, [], []);
    writeFileSync(join(dir, VERIFY_OWNER_MARKER), String(process.pid), { mode: 0o600 });
    return dir;
  }

  /**
   * Records the group `pid` leads, spawned for `command`, with its leader's start time. Never
   * throws: the first time the group cannot be recorded (no `ps`, no temp dir), returns why, for
   * the run to fail with.
   */
  addGroup(pid: number, command: string): string | null {
    return this.#record(command, () => {
      this.#groups.push({ pgid: pid, started: startTime(pid), command });
    });
  }

  /**
   * Records before its first call runs that the run's session uses `driver`: a driver starts its
   * daemon in a process group of its own, which no recorded group holds. Returns why it could not
   * be recorded, as `addGroup` does; null for a run without a session.
   */
  useSession(driver: VerifySessionDriver): string | null {
    const session = this.#session;
    if (session === null || session.drivers.includes(driver)) return null;
    return this.#record(`the ${driver} session ${session.name}`, () => {
      this.#session = { ...session, drivers: [...session.drivers, driver] };
    });
  }

  /** The session once a driver used it, else null. */
  usedSession(): VerifyRecordedSession | null {
    return this.#session !== null && this.#session.drivers.length > 0 ? this.#session : null;
  }

  /** Applies `change`, then rewrites the record in the process dir (made on first use). */
  #record(what: string, change: () => void): string | null {
    try {
      change();
      this.#processDir ??= this.make();
      this.#write(this.#processDir, this.#groups, this.#session?.drivers ?? []);
      return null;
    } catch (error) {
      if (this.#unrecorded) return null;
      this.#unrecorded = true;
      const reason = error instanceof Error ? error.message : String(error);
      return `the runner could not record ${what} for aletha verify cleanup after a killed run: ${reason}`;
    }
  }

  /** Writes the record into `dir` by a rename, so a reader never sees half of it. */
  #write(
    dir: string,
    groups: readonly VerifyRecordedGroup[],
    drivers: readonly VerifySessionDriver[],
  ): void {
    this.#owner ??= { pid: process.pid, started: startTime(process.pid) };
    const file = join(dir, VERIFY_PROCESS_RECORD);
    const session = this.#session === null ? null : { ...this.#session, drivers: [...drivers] };
    const text = verifyProcessRecord(this.#skill, this.#owner, groups, session);
    writeFileSync(`${file}.next`, text, { mode: 0o600 });
    renameSync(`${file}.next`, file);
  }
}
