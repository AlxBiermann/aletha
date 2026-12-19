import {
  closeSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { BigIntStats } from "node:fs";

interface Replacement {
  readonly mode: number;
  readonly verify: () => void;
}

function owns(temp: string, created: BigIntStats): boolean {
  const current = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
  return current?.dev === created.dev && current.ino === created.ino;
}

/** Never truncate or clean up someone else's scratch file, even on a failed exclusive open. */
export function writeBaseline(path: string, text: string, replacement?: Replacement): void {
  const temp = `${path}.${String(process.pid)}.tmp`;
  const fd = openSync(temp, "wx", replacement?.mode);
  let created: BigIntStats | undefined;
  try {
    try {
      created = fstatSync(fd, { bigint: true });
      writeFileSync(fd, text);
      if (replacement !== undefined && Number(created.mode & 0o777n) !== replacement.mode) {
        fchmodSync(fd, replacement.mode);
      }
    } finally {
      closeSync(fd);
    }
    replacement?.verify();
    if (!owns(temp, created)) throw new Error(`${temp}: scratch file changed before rename`);
    renameSync(temp, path);
  } catch (error) {
    if (created !== undefined && owns(temp, created)) unlinkSync(temp);
    throw error;
  }
}
