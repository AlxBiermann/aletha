import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CockpitFailure } from "./repository.ts";

/**
 * Writes `text` to `path` through a temp file renamed over it, so a failed write leaves an older
 * page whole; `shown` names it in the refusal of `command`.
 */
export function writePageFile(command: string, path: string, shown: string, text: string): void {
  const temp = `${path}.${String(process.pid)}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, text);
    renameSync(temp, path);
  } catch (error) {
    if (existsSync(temp)) rmSync(temp);
    const reason = error instanceof Error ? error.message : String(error);
    throw new CockpitFailure([`${command}: cannot write ${shown}: ${reason}`]);
  }
}
