// The evidence page's way from `gate-exec` to the PR (.github/workflows/gate.yml): the steps
// `Evidence page` and `Upload the evidence page` of `gate-exec`, and the job `evidence-link`. Read
// from the file as lines (`gate:actions-pinned` keeps workflows inside a line grammar), and the two
// `run:` scripts executed as Actions runs them (`bash -e`, pipefail) with stub commands: the
// with-page path cannot run in CI before a PR with media exists, so it runs here.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workflowProblems } from "../gate/checks/actions-pinned.mjs";
import { ROOT } from "../lib/sh.mjs";
import { MARKER, RETENTION_DAYS } from "./evidence-comment.mjs";

const PATH = ".github/workflows/gate.yml";
const TEXT = readFileSync(join(ROOT, PATH), "utf8");
const LINES = TEXT.split("\n");

const indentOf = (line) => /^ */.exec(line)[0].length;
const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");
/** `line` without a trailing ` # comment` (the values read here hold no ` #`). */
const code = (line) => line.replace(/ +#.*$/, "");

/** The code lines under the line `header` (exact), up to the next code line indented no deeper. */
function block(lines, header) {
  const start = lines.indexOf(header);
  if (start === -1) throw new Error(`${PATH}: no line ${JSON.stringify(header)}`);
  const own = indentOf(header);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (isCode(line) && indentOf(line) <= own) break;
    if (isCode(line)) body.push(code(line));
  }
  return body;
}

/** Each step of job `job` as its lines, the `- ` of the first one replaced by two spaces. */
function steps(job) {
  const all = [];
  for (const line of block(block(LINES, `  ${job}:`), "    steps:")) {
    if (line.startsWith("      - ")) all.push([`        ${line.slice(8)}`]);
    else all.at(-1).push(line);
  }
  return all;
}

/** The value of the key `key` at the step's own level, or null. */
function field(step, key) {
  const prefix = `        ${key}: `;
  const line = step.find((l) => l.startsWith(prefix));
  return line === undefined ? null : line.slice(prefix.length);
}

/** The mapping under the step's key `key` (`with`, `env`) as an object of strings. */
function mapping(step, key) {
  const lines = block(step, `        ${key}:`).filter((l) => indentOf(l) === 10);
  return Object.fromEntries(
    lines.map((l) =>
      l
        .trim()
        .split(/: (.*)/s)
        .slice(0, 2),
    ),
  );
}

/** The step's `run: |` script without its indent (comment lines inside it dropped by `block`). */
const script = (step) => block(step, "        run: |").map((l) => l.slice(10));

const stepNamed = (job, name) => {
  const found = steps(job).filter((s) => field(s, "name") === name);
  expect(found, `one step named ${name} in ${job}`).toHaveLength(1);
  return found[0];
};

/** The job's lines at its own key level (`    key: value`), comments dropped. */
const jobKeys = (job) => block(LINES, `  ${job}:`).filter((l) => indentOf(l) === 4);

let temp;
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), "aletha-evidence-workflow-"));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

/** Writes an executable stub `name` into `dir` with the shell text `body`. */
function stub(dir, name, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
}

/** Runs `lines` as Actions runs a `shell: bash` step, in `cwd`, with exactly `env`. */
function runBash(lines, cwd, env) {
  const result = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", lines.join("\n")],
    {
      cwd,
      env,
      encoding: "utf8",
    },
  );
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * The `Evidence page` script with a `node` that prints `out` and exits `exit` (the CLI's stdout and
 * stderr go to the same file). Returns the exit code, the log, and the step outputs written.
 */
function runPage(out, exit) {
  const bin = join(temp, "bin");
  writeFileSync(join(temp, "cli-out.txt"), out);
  stub(bin, "node", `cat "${join(temp, "cli-out.txt")}"\nexit ${String(exit)}`);
  const output = join(temp, "github-output");
  writeFileSync(output, "");
  const env = {
    PATH: `${bin}${delimiter}${SYSTEM_PATH}`,
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: output,
  };
  const result = runBash(script(stepNamed("gate-exec", "Evidence page")), temp, env);
  return { ...result, outputs: readFileSync(output, "utf8") };
}

describe(`${PATH}: gate-exec builds and uploads the evidence page`, () => {
  it("keeps contents: read only and exposes the upload's URL as page-url", () => {
    const job = block(LINES, "  gate-exec:");
    expect(block(job, "    permissions:")).toEqual(["      contents: read"]);
    expect(block(job, "    outputs:")).toEqual([
      "      page-url: ${{ steps.upload.outputs.artifact-url }}",
    ]);
    expect(job.join("\n")).not.toMatch(/github\.token|GITHUB_TOKEN|GH_TOKEN|secrets\.|: *write/);
  });

  it("builds the page after the evidence re-run, wherever gate-exec runs, and uploads it last", () => {
    const names = steps("gate-exec").map((s) => field(s, "name"));
    expect(names.slice(-3)).toEqual([
      "Re-run evidence",
      "Evidence page",
      "Upload the evidence page",
    ]);
    const page = stepNamed("gate-exec", "Evidence page");
    expect(field(page, "id")).toBe("page");
    // No step condition: the job's own `if` (never on a push) decides; workflows.test.mjs
    // simulates which events reach these steps.
    expect(field(page, "if")).toBeNull();
    expect(field(page, "shell")).toBe("bash");
    expect(script(page)).toContain(
      'node packages/cli/src/bin.ts evidence page > "$RUNNER_TEMP/page.txt" 2>&1 || code=$?',
    );
    expect(script(page).join("\n")).not.toMatch(/\$\{\{/);
  });

  it("uploads one unzipped file, pinned, for 30 days, only when a page was printed", () => {
    const upload = stepNamed("gate-exec", "Upload the evidence page");
    expect(field(upload, "id")).toBe("upload");
    expect(field(upload, "if")).toBe("steps.page.outputs.path != ''");
    expect(field(upload, "uses")).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(mapping(upload, "with")).toEqual({
      name: "${{ steps.page.outputs.name }}",
      path: "${{ steps.page.outputs.path }}",
      archive: "false",
      "include-hidden-files": "true",
      overwrite: "true",
      "retention-days": String(RETENTION_DAYS),
      "if-no-files-found": "error",
    });
    expect(workflowProblems(PATH, TEXT)).toEqual([]);
  });

  it("hands a printed page's path and file name to the upload", () => {
    const result = runPage("page: .aletha/.cache/evidence/241/evidence-241.html\n", 0);
    expect(result.code).toBe(0);
    expect(result.outputs).toBe(
      "path=.aletha/.cache/evidence/241/evidence-241.html\nname=evidence-241.html\n",
    );
  });

  it.each([
    ["no registered media", "page: none (no run registered artifacts)\n", 0, "nothing to upload"],
    [
      "a branch that is not a ticket branch",
      "evidence page: not on a ticket branch (agent/<N>-…); start the ticket first: node tools/ticket.mjs start <N>\n",
      1,
      "not a ticket branch: nothing to upload",
    ],
  ])("passes %s without an upload", (_name, out, exit, says) => {
    const result = runPage(out, exit);
    expect(result.code).toBe(0);
    expect(result.outputs).toBe("");
    expect(result.out).toContain(says);
  });

  it.each([
    [
      "a page refusal (over the cap)",
      "evidence page: P1 video a.webm is 30.0 MiB, over 25 MiB\n",
      1,
    ],
    ["a path outside .aletha/.cache/evidence/", "page: /etc/passwd\n", 0],
    ["a path with a parent segment", "page: .aletha/.cache/evidence/1/../../../x.html\n", 0],
    ["a second line after the path", "page: .aletha/.cache/evidence/1/evidence-1.html\nx\n", 0],
    ["exit 0 with another last line", "done\n", 0],
    ["exit 0 with no output", "", 0],
    ["a page line with a non-zero exit", "page: .aletha/.cache/evidence/1/evidence-1.html\n", 2],
    ["the branch refusal with exit 2", "evidence page: not on a ticket branch (agent/<N>-…)\n", 2],
  ])("fails closed on %s", (_name, out, exit) => {
    const result = runPage(out, exit);
    expect(result.code).toBe(1);
    expect(result.outputs).toBe("");
    expect(result.out).toContain("::error::evidence page exited");
  });
});

const REPO = "AlxBiermann/aletha";
const RUN = "45210000001";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const URL = `https://github.com/${REPO}/actions/runs/${RUN}/artifacts/4815162342`;
const BOT_USER = { login: "github-actions[bot]", type: "Bot" };

/**
 * The `Comment the evidence page` script in a directory holding the default branch's
 * tools/ci/evidence-comment.mjs under base/ (unless `script` is false), with the real Node and a
 * `gh` stub that answers the comments listing with `comments` and logs every call.
 */
function runComment({ pageUrl, comments = [[]], script: withScript = true }) {
  if (withScript) {
    mkdirSync(join(temp, "base", "tools", "ci"), { recursive: true });
    copyFileSync(
      join(ROOT, "tools", "ci", "evidence-comment.mjs"),
      join(temp, "base", "tools", "ci", "evidence-comment.mjs"),
    );
  }
  const bin = join(temp, "bin");
  const log = join(temp, "gh.log");
  writeFileSync(log, "");
  writeFileSync(join(temp, "comments.fixture.json"), JSON.stringify(comments));
  stub(
    bin,
    "gh",
    [
      `printf '%s\\n' "$*" >> "${log}"`,
      'for arg in "$@"; do case "$arg" in body=@*) printf \'%s\' "body:" >> "' +
        log +
        '"; cat "${arg#body=@}" >> "' +
        log +
        '";; esac; done',
      `case "$*" in *--slurp*) cat "${join(temp, "comments.fixture.json")}";; esac`,
    ].join("\n"),
  );
  const event = join(temp, "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, head: { sha: SHA } } }));
  const env = {
    PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${SYSTEM_PATH}`,
    RUNNER_TEMP: temp,
    GITHUB_REPOSITORY: REPO,
    GITHUB_RUN_ID: RUN,
    GITHUB_EVENT_PATH: event,
    GH_TOKEN: "stub",
    PAGE_URL: pageUrl,
    PR: "7",
  };
  const result = runBash(
    script(stepNamed("evidence-link", "Comment the evidence page")),
    temp,
    env,
  );
  return { ...result, gh: readFileSync(log, "utf8") };
}

const LIST = `api --paginate --slurp repos/${REPO}/issues/7/comments`;

describe(`${PATH}: evidence-link comments the page from base-branch code`, () => {
  it("needs gate-exec, runs unless cancelled, on pull requests from this repository only", () => {
    expect(jobKeys("evidence-link")).toEqual([
      `    name: "\${{ (github.event.action == 'edited' && !github.event.changes.base) && 'evidence-link (not re-run: text edit)' || 'evidence-link' }}"`,
      "    needs: gate-exec",
      "    if: ${{ !cancelled() && !(github.event.action == 'edited' && !github.event.changes.base) && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository }}",
      "    runs-on: ubuntu-latest",
      "    timeout-minutes: 5",
      "    permissions:",
      "    steps:",
    ]);
    expect(block(block(LINES, "  evidence-link:"), "    permissions:")).toEqual([
      "      contents: read",
      "      pull-requests: write",
    ]);
  });

  it("checks out only the default branch's tools/ci/ and .nvmrc, never the PR head", () => {
    const all = steps("evidence-link");
    expect(all.map((s) => field(s, "name") ?? field(s, "uses")?.split("@")[0])).toEqual([
      "Check out the comment script into base/",
      "actions/setup-node",
      "Comment the evidence page",
    ]);
    const checkout = all[0];
    expect(field(checkout, "uses")).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(mapping(checkout, "with")).toEqual({
      ref: "${{ github.event.repository.default_branch }}",
      path: "base",
      "persist-credentials": "false",
      "sparse-checkout-cone-mode": "false",
      "sparse-checkout": "|",
    });
    expect(block(checkout, "          sparse-checkout: |").map((l) => l.trim())).toEqual([
      "/tools/ci/",
      "/.nvmrc",
    ]);
    expect(mapping(all[1], "with")).toEqual({
      "node-version-file": "base/.nvmrc",
      "package-manager-cache": "false",
    });
    const job = block(LINES, "  evidence-link:").join("\n");
    expect(job).not.toMatch(/head\.sha|head\.ref|head_ref|github\.sha|merge/);
  });

  it("passes values through env only, never ${{ }} inside the script", () => {
    const step = stepNamed("evidence-link", "Comment the evidence page");
    expect(mapping(step, "env")).toEqual({
      GH_TOKEN: "${{ github.token }}",
      PAGE_URL: "${{ needs.gate-exec.outputs.page-url }}",
      PR: "${{ github.event.pull_request.number }}",
    });
    expect(script(step).join("\n")).not.toMatch(/\$\{\{/);
  });

  it("stays out of the required checks and the main-red job", () => {
    const ruleset = JSON.parse(readFileSync(join(ROOT, ".github", "ruleset-main.json"), "utf8"));
    const contexts = ruleset.rules.required_status_checks.required_status_checks.map(
      (c) => c.context,
    );
    expect(contexts).toEqual(["gate", "gate-exec", "workflow-lint"]);
    expect(jobKeys("main-red")).toContain("    needs: [gate, gate-exec, workflow-lint]");
  });

  it("creates the comment for a page when the PR has no evidence comment", () => {
    const other = { id: 11, user: { login: "AlxBiermann", type: "User" }, body: `${MARKER}\nmine` };
    const result = runComment({ pageUrl: URL, comments: [[other]] });
    expect(result.code).toBe(0);
    expect(result.out).toContain("created the evidence comment");
    const calls = result.gh.split("\n");
    expect(calls[0]).toBe(LIST);
    expect(calls[1]).toBe(
      `api -X POST repos/${REPO}/issues/7/comments -F body=@${temp}/comment.md`,
    );
    expect(result.gh).toContain(`body:${MARKER}\n`);
    expect(result.gh).toContain(`[Open the evidence page](${URL}) of \`0123456\``);
  });

  it.each([
    ["a page", URL, `(${URL})`],
    ["no page", "", "uploaded no evidence page for `0123456`"],
  ])(
    "updates the marked comment of github-actions[bot] in place for %s",
    (_name, pageUrl, text) => {
      const marked = { id: 42, user: BOT_USER, body: `${MARKER}\nold` };
      const result = runComment({ pageUrl, comments: [[], [marked]] });
      expect(result.code).toBe(0);
      expect(result.out).toContain("updated the evidence comment 42");
      const calls = result.gh.split("\n");
      expect(calls[1]).toBe(
        `api -X PATCH repos/${REPO}/issues/comments/42 -F body=@${temp}/comment.md`,
      );
      expect(result.gh).toContain(text);
      expect(result.gh).not.toContain("-X POST");
    },
  );

  it("does nothing without a page and without a marked comment", () => {
    const unmarked = { id: 5, user: BOT_USER, body: "protected-paths: …" };
    const result = runComment({ pageUrl: "", comments: [[unmarked]] });
    expect(result.code).toBe(0);
    expect(result.out).toContain("no evidence page and no evidence comment: nothing to do");
    expect(result.gh).toBe(`${LIST}\n`);
  });

  it("prints a notice and exits 0 while the script is not on the default branch", () => {
    const result = runComment({ pageUrl: URL, script: false });
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      "::notice::base/tools/ci/evidence-comment.mjs is not on the default branch yet",
    );
    expect(result.gh).toBe("");
  });

  it("fails before any API call on a URL that is not this run's artifact", () => {
    const result = runComment({ pageUrl: URL.replace(RUN, "1") });
    expect(result.code).toBe(1);
    expect(result.out).toContain("evidence comment: the page URL is not an artifact of run");
    expect(result.gh).toBe("");
  });
});
