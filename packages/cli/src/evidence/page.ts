import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  NO_PAGE,
  SIGNATURE_BYTES,
  checkedMedia,
  evidencePagePath,
  pageSizeRefusal,
  plannedPage,
  renderEvidencePage,
} from "@trellis/core";
import type { CheckedMedia, EvidenceRun, PageMedia, PageProbe } from "@trellis/core";
import { fileState, readText } from "./artifacts.ts";
import { EvidenceFailure } from "./repo.ts";

// `trellis evidence page`: the file system half. The checks, refusal texts and the HTML are
// `core/src/evidence-page.ts`; this reads the files through a probe, encodes them as base64 and
// writes the page only once every artifact passed.

/** The first `SIGNATURE_BYTES` bytes of `file` (fewer when it is shorter). */
function readHead(file: string): Uint8Array {
  const head = Buffer.alloc(SIGNATURE_BYTES);
  const fd = openSync(file, "r");
  try {
    return head.subarray(0, readSync(fd, head, 0, SIGNATURE_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

/** Reads the files of the repo at `root` for `checkedMedia`. */
function probeOf(root: string): PageProbe {
  const realRoot = realpathSync(root);
  return {
    state: (path) => fileState(root, realRoot, path),
    head: (path) => readHead(join(root, path)),
    text: (path) => readText(join(root, path)),
  };
}

/** The checked media grouped by run, in order, each file read in full and base64-encoded. */
function embedded(root: string, checked: readonly CheckedMedia[]): Map<EvidenceRun, PageMedia[]> {
  const runs = new Map<EvidenceRun, PageMedia[]>();
  for (const { run, artifact, chapters } of checked) {
    const base64 = readFileSync(join(root, artifact.path)).toString("base64");
    const media = runs.get(run) ?? [];
    media.push({ kind: artifact.kind, path: artifact.path, base64, chapters });
    runs.set(run, media);
  }
  return runs;
}

/**
 * Removes the page of `issue` left by an earlier build in the repo at `root`; called before
 * anything else is checked, so a refusal or a bundle without media never leaves a stale page.
 */
export function removePage(root: string, issue: number): void {
  rmSync(join(root, evidencePagePath(issue)), { force: true });
}

/**
 * Builds the page of `issue` from `runs` (the validated bundle) in the repo at `root` at
 * `commit` and returns the line to print: `page: <path>`, or `NO_PAGE` when no run registered
 * artifacts (nothing written). Any refusal throws an `EvidenceFailure` before the page is written.
 */
export function writePage(
  root: string,
  issue: number,
  runs: readonly EvidenceRun[],
  commit: string,
): string {
  const plan = plannedPage(runs);
  if ("refusal" in plan) throw new EvidenceFailure(plan.refusal);
  if (plan.media.length === 0) return NO_PAGE;
  const probe = probeOf(root);
  const checked = plan.media.map((media) => {
    const result = checkedMedia(media, probe);
    if ("refusal" in result) throw new EvidenceFailure(result.refusal);
    return result;
  });
  const tooBig = pageSizeRefusal(checked);
  if (tooBig !== null) throw new EvidenceFailure(tooBig);
  const pageRuns = [...embedded(root, checked)].map(([run, media]) => ({ run, media }));
  const html = renderEvidencePage({
    issue,
    commit,
    runs: pageRuns,
    withoutMedia: plan.withoutMedia,
  });
  const page = evidencePagePath(issue);
  const file = join(root, page);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, html);
  renameSync(`${file}.tmp`, file);
  return `page: ${page}`;
}
