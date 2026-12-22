// Skip instructions in what `ship` writes (#1251): `upsertPr` with a stub `gh` on PATH that keeps the
// title and body it gets, and the check of the HEAD commit's message.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { upsertPr } from "./github.mjs";
import { headSkipProblem, withoutSkips } from "./skip-ci.mjs";

/** GitHub's documented forms, then the same over a line break or another space, and what stands in the PR in their place. */
const FORMS = [
  ["[skip ci]", "[skip-ci]"],
  ["[ci skip]", "[ci-skip]"],
  ["[no ci]", "[no-ci]"],
  ["[skip actions]", "[skip-actions]"],
  ["[actions skip]", "[actions-skip]"],
  ["skip-checks: true", "skip-checks= true"],
  ["skip-checks:true", "skip-checks=true"],
  ["[skip\nci]", "[skip-ci]"],
  ["[no\u00a0ci]", "[no-ci]"],
  ["skip-checks:\n true", "skip-checks=\n true"],
];

const STUB_GH = `#!/usr/bin/env node
const { copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[1] === "list") {
  process.stdout.write(readFileSync(__dirname + "/open.json", "utf8"));
} else {
  copyFileSync(args[args.indexOf("--body-file") + 1], __dirname + "/body.md");
  writeFileSync(__dirname + "/title.txt", args[args.indexOf("--title") + 1]);
  process.stdout.write("https://github.com/o/r/pull/7\\n");
}
`;

describe("skip instruction", () => {
  let bin;
  beforeEach(() => {
    bin = mkdtempSync(join(tmpdir(), "aletha-skip-ci-"));
    writeFileSync(join(bin, "gh"), STUB_GH);
    chmodSync(join(bin, "gh"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(bin, { recursive: true, force: true });
  });

  /** What the PR holds after `upsertPr`, with `open` the PR that was there before (or none). */
  function written(title, body, open = []) {
    writeFileSync(join(bin, "open.json"), JSON.stringify(open));
    upsertPr("o/r", "topic", title, body);
    const read = (name) => readFileSync(join(bin, name), "utf8");
    return { title: read("title.txt"), body: read("body.md") };
  }

  it.each(FORMS)("skip instruction %s in a new PR's title and body becomes %s", (form, inert) => {
    expect(written(`fix: ${form}`, `## Review\n\n| finding \`${form}\` |\n\n${form}`)).toEqual({
      title: `fix: ${inert}`,
      body: `## Review\n\n| finding \`${inert}\` |\n\n${inert}`,
    });
  });

  it("skip instruction in a section kept from the open PR's body is made inert too", () => {
    const open = { number: 7, url: "u", title: "fix: x", body: "## By hand\n\nsays [skip ci]\n" };
    const { body } = written("fix: x", "## Summary\n\nnew\n", [open]);
    expect(body).toContain("## By hand");
    expect(body).toContain("says [skip-ci]");
  });

  it("skip instruction written in another case or spacing counts; other brackets stay", () => {
    expect(withoutSkips("[Skip CI] [NO  CI] Skip-Checks : TRUE")).toBe(
      "[Skip-CI] [NO-CI] Skip-Checks= TRUE",
    );
    const plain =
      "- [ ] **P1** [skipped ci] [skip ci checks] [ci actions] skip-checks: false [x](ci) skip ci";
    expect(withoutSkips(plain)).toBe(plain);
  });

  it.each(FORMS)("skip instruction %s in HEAD's message is refused before the push", (form) => {
    const problem = headSkipProblem(`docs: explain the switch\n\nIt is ${form}\n`);
    expect(problem.cause).toContain(JSON.stringify(form));
    expect(problem.next).toContain("git commit --allow-empty");
    expect(headSkipProblem(withoutSkips(form))).toBeNull();
  });
});
