import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCENE_DAY, buildScene, copyMedia } from "../../../../fixtures/cockpit/scene.ts";
import { branchChangeKey } from "../evidence/index.ts";
import { metricsHistory } from "../testing/index.ts";
import { runReview } from "./review.ts";
import type { ReviewOptions } from "./review.ts";

const { ENV } = metricsHistory();
let dir = "";
let other = "";

const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: ENV, stdio: "pipe" });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "aletha-cockpit-"));
  buildScene({ dir, env: ENV, keyOf: (root) => branchChangeKey(root) });
  // A second checkout of the head whose proofs wrote media, next to the reviewer's own on main.
  other = join(mkdtempSync(join(tmpdir(), "aletha-cockpit-")), "checkout");
  git("worktree", "add", "-q", other, "agent/111-greeting");
  copyMedia(other);
});
afterAll(() => {
  for (const path of [dir, join(other, "..")]) rmSync(path, { recursive: true, force: true });
});

function review(options: Partial<ReviewOptions> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = runReview(
    { out: "out", media: [], ...options },
    {
      cwd: dir,
      now: () => new Date(`${SCENE_DAY}T12:00:00Z`),
      log: (line) => lines.push(line),
      error: (line) => errors.push(line),
    },
  );
  const page = (name: string) => readFileSync(join(dir, "out", name), "utf8");
  return { code, lines, errors, page };
}

describe("aletha cockpit review", () => {
  it("writes the queue and one view per waiting pull request, and removes older views", () => {
    review();
    writeFileSync(join(dir, "out/pull-99.html"), "a merged one");
    writeFileSync(join(dir, "out/notes.html"), "mine");
    const { code, lines, page } = review();
    expect(code).toBe(0);
    expect(readdirSync(join(dir, "out")).sort()).toEqual([
      "notes.html",
      ...[11, 12, 13, 14, 16, 17, 19].map((n) => `pull-${String(n)}.html`),
      "queue.html",
    ]);
    expect(lines[0]).toBe("page: out/queue.html");
    for (const name of [11, 12, 13, 14, 16, 17, 19].map((n) => `pull-${String(n)}.html`)) {
      expect(page("queue.html")).toContain(`<a href="${name}">`);
    }
    expect(page("queue.html")).toContain(
      "No sample was drawn: nobody fetched the merged changes yet. Run aletha metrics fetch --since 2026-12-14.",
    );
  });

  it("embeds media only from a checkout of exactly this head", () => {
    copyMedia(dir);
    const without = review().page("pull-11.html");
    expect(without).toContain("no checkout of this head was named (--media &lt;checkout&gt;)");
    expect(without).not.toMatch(/<video|<img/);
    const { page } = review({ media: [other] });
    expect(page("pull-11.html")).toMatch(/<video [^>]+ src="data:video\/webm;base64,GkXf/);
    expect(page("pull-11.html")).toContain('<img src="data:image/png;base64,iVBOR');
    expect(page("pull-11.html")).toContain(
      "The greeting &lt;b&gt;names&lt;/b&gt; the \\u{202e}visitor",
    );
  });

  it("says why when a registered file is not what it claims to be, and shows no media then", () => {
    const file = join(other, ".aletha/.cache/drive/greeting/greeting.png");
    writeFileSync(file, "<script>alert(1)</script>");
    const view = review({ media: [other] }).page("pull-11.html");
    copyMedia(other);
    expect(view).toContain("is not a PNG file");
    expect(view).not.toMatch(/<video|<img|<script/);
  });

  it("refuses a folder it cannot write and leaves no half page", () => {
    writeFileSync(join(dir, "file"), "x");
    const { code, errors } = review({ out: "file/pages" });
    expect(code).toBe(1);
    expect(errors[0]).toMatch(/^cockpit review: cannot (?:write|clear) file\/pages/);
    expect(existsSync(join(dir, "file/pages"))).toBe(false);
  });
});
