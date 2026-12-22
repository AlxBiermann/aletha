import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  SIGNATURE_BYTES,
  checkedPage,
  evidencePagePath,
  plannedPage,
  renderEvidencePage,
  unreadableRefusal,
} from "@aletha/core";
import type { CheckedMedia, EvidenceRun, PageMedia, PageProbe } from "@aletha/core";
import { fileState, readText, rootOf } from "./artifacts.ts";
import type { ArtifactRoots } from "./artifacts.ts";
import { EvidenceFailure, isFileError } from "./repo.ts";

// `aletha evidence page`: the file system half. The checks, refusal texts and the HTML are
// `core/src/evidence-page.ts`; this reads the files through a probe, encodes them as base64 and
// writes the page only once every artifact passed.

/** The first `SIGNATURE_BYTES` bytes of `file` (fewer when it is shorter), or null when unreadable. */
function readHead(file: string): Uint8Array | null {
  const head = Buffer.alloc(SIGNATURE_BYTES);
  let fd;
  let bytes;
  try {
    fd = openSync(file, "r");
    bytes = readSync(fd, head, 0, SIGNATURE_BYTES, 0);
  } catch (error) {
    if (isFileError(error)) return null;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return head.subarray(0, bytes);
}

/** The base64 contents of the file of `media` (`rootOf` names its folder), or an `EvidenceFailure`. */
function base64Of(roots: ArtifactRoots, media: CheckedMedia): string {
  const { path } = media.artifact;
  try {
    return readFileSync(join(rootOf(roots, path), path)).toString("base64");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "read failed";
    throw new EvidenceFailure(unreadableRefusal(media, code));
  }
}

/** Reads the files of `roots` for `checkedPage`, each in the folder `rootOf` names. */
function probeOf(roots: ArtifactRoots): PageProbe {
  return {
    state: (path) => fileState(roots, path),
    head: (path) => readHead(join(rootOf(roots, path), path)),
    text: (path) => readText(join(rootOf(roots, path), path)),
  };
}

/** The checked media grouped by run, in order, each file read in full and base64-encoded. */
function embedded(
  roots: ArtifactRoots,
  checked: readonly CheckedMedia[],
): Map<EvidenceRun, PageMedia[]> {
  const runs = new Map<EvidenceRun, PageMedia[]>();
  for (const media of checked) {
    const { run, artifact, chapters } = media;
    const list = runs.get(run) ?? [];
    list.push({
      kind: artifact.kind,
      path: artifact.path,
      base64: base64Of(roots, media),
      chapters,
    });
    runs.set(run, list);
  }
  return runs;
}

/**
 * Removes the page of `issue` left by an earlier build under the state root `root`; called before
 * anything else is checked, so a refusal or a bundle without media never leaves a stale page.
 */
export function removePage(root: string, issue: number): void {
  rmSync(join(root, evidencePagePath(issue)), { force: true });
}

/**
 * The media `runs` registered, by run, checked by `checkedPage` and read in full from `roots`, and
 * the runs without media. Any refusal is an `EvidenceFailure`, and nothing is returned then.
 */
export function embeddedMedia(roots: ArtifactRoots, runs: readonly EvidenceRun[]) {
  const plan = plannedPage(runs);
  const checked = checkedPage(plan.media, probeOf(roots));
  if ("refusal" in checked) throw new EvidenceFailure(checked.refusal);
  return { media: embedded(roots, checked.media), withoutMedia: plan.withoutMedia };
}

/**
 * Builds the page of `issue` from `runs` (the validated bundle) at `commit` under the state root
 * of `roots` and returns its state-root-relative path, or null when no run registered artifacts
 * (nothing written). Any refusal throws an `EvidenceFailure` before the page is written.
 */
export function writePage(
  roots: ArtifactRoots,
  issue: number,
  runs: readonly EvidenceRun[],
  commit: string,
): string | null {
  const { media: byRun, withoutMedia } = embeddedMedia(roots, runs);
  if (byRun.size === 0) return null;
  const pageRuns = [...byRun].map(([run, media]) => ({ run, media }));
  const html = renderEvidencePage({
    issue,
    commit,
    runs: pageRuns,
    withoutMedia,
  });
  const page = evidencePagePath(issue);
  const file = join(roots.state, page);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, html);
  renameSync(`${file}.tmp`, file);
  return page;
}
