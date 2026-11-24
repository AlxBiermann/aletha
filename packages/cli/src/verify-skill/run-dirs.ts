import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  VERIFY_OWNER_MARKER,
  VERIFY_PROCESS_RECORD,
  VERIFY_TEMP_PREFIX,
  verifyProcessRecord,
} from "@trellis/core";
import type { VerifyProcessRecord, VerifyRecordedGroup } from "@trellis/core";
import type { RunResources } from "./process.ts";
import { startTime } from "./ps.ts";

/**
 * The temp dirs of one run and its process record. Every dir gets the record (the skill, the
 * owner: this process with its start time) and then the owner marker; the first dir made for a
 * process group also lists every group the run started, rewritten as each one is spawned, so
 * `trellis verify cleanup` can stop them after the CLI was killed. All are removed at the run's end
 * (`RunResources.removeTempDirs`).
 */
export class RunDirs {
  readonly #skill: string;
  readonly #resources: RunResources;
  readonly #groups: VerifyRecordedGroup[] = [];
  #owner: VerifyProcessRecord["owner"] | null = null;
  #processDir: string | null = null;
  /** The record could not be written once already; the run failed for it then. */
  #unrecorded = false;

  constructor(skill: string, resources: RunResources) {
    this.#skill = skill;
    this.#resources = resources;
  }

  /** A new `trellis-verify-*` dir with the process record and the owner marker. */
  make(): string {
    const dir = mkdtempSync(join(tmpdir(), VERIFY_TEMP_PREFIX));
    this.#resources.tempDirs.push(dir);
    this.#write(dir, []);
    writeFileSync(join(dir, VERIFY_OWNER_MARKER), String(process.pid));
    return dir;
  }

  /**
   * Records the group `pid` leads, spawned for `command`, with its leader's start time. Never
   * throws: the first time the record cannot be written, returns why, for the run to fail with.
   */
  addGroup(pid: number, command: string): string | null {
    this.#groups.push({ pgid: pid, started: startTime(pid), command });
    try {
      this.#processDir ??= this.make();
      this.#write(this.#processDir, this.#groups);
      return null;
    } catch (error) {
      if (this.#unrecorded) return null;
      this.#unrecorded = true;
      const reason = error instanceof Error ? error.message : String(error);
      return `the runner could not write its process record, so trellis verify cleanup could not stop ${command} after a killed run: ${reason}`;
    }
  }

  /** Writes the record into `dir` by a rename, so a reader never sees half of it. */
  #write(dir: string, groups: readonly VerifyRecordedGroup[]): void {
    this.#owner ??= { pid: process.pid, started: startTime(process.pid) };
    const file = join(dir, VERIFY_PROCESS_RECORD);
    writeFileSync(`${file}.next`, verifyProcessRecord(this.#skill, this.#owner, groups));
    renameSync(`${file}.next`, file);
  }
}
