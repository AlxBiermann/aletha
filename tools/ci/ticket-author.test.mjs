import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPolicy } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { APP_BOT, MAX_TICKETS, ticketNumbers, verdict } from "./ticket-author.mjs";

const CLI = join(ROOT, "tools", "ci", "ticket-author.mjs");
const { branchPrefix, codeOwner } = loadPolicy(ROOT);
const REPO = "o/r";
const HEAD = `abcdef1${"0".repeat(33)}`;
const OLD = `1234567${"0".repeat(33)}`;
const BOT = "github-actions[bot]";

const issue = (number, login, type = login?.endsWith("[bot]") ? "Bot" : "User") => ({
  number,
  user: login === null ? null : { login, type },
});
const pull = ({ body = "", ref = "topic" } = {}) => ({
  body,
  head: { sha: HEAD, ref, repo: { full_name: REPO } },
  base: { ref: "main" },
});

describe("ticket author: the tickets a pull request names", () => {
  const numbers = (pr) => ticketNumbers(pr, { repo: REPO, branchPrefix });

  it("reads closing keywords in every spelling GitHub takes, and the ticket branch as ship does", () => {
    const body = [
      "Closes #12",
      "fixes: o/r#13 and RESOLVED https://github.com/o/r/issues/14",
      "fix #12, **Closes** #15, Fixes\n#16, resolves\u00a0#17",
      "__Fixes__: #18, _closes_ #19",
    ].join("\n");
    expect(numbers(pull({ body, ref: `${branchPrefix}9-topic` }))).toEqual([
      9, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    expect(numbers(pull({ ref: `${branchPrefix}0789-x` }))).toEqual([789]);
  });

  it("ignores other repositories, bare mentions and branches that name no ticket", () => {
    const body = "Closes other/repo#3, see #4, prefixes #5, closes https://github.com/x/y/issues/6";
    expect(numbers(pull({ body, ref: `${branchPrefix}x-7` }))).toEqual([]);
    expect(numbers({})).toEqual([]);
    expect(numbers(pull({ ref: `topic/${branchPrefix}8-x` }))).toEqual([]);
  });

  it("reads a body near GitHub's 65,536-character limit in linear time, emphasis runs included", () => {
    // A quadratic pattern needs many seconds here and fails on the test timeout.
    const run = "*".repeat(65_000);
    expect(numbers(pull({ body: `closes${run}` }))).toEqual([]);
    expect(numbers(pull({ body: `closes${run} #5` }))).toEqual([5]);
    expect(numbers(pull({ body: `closes:${run}\n${run}` }))).toEqual([]);
  });
});

describe("ticket author: the verdict", () => {
  it("approves a ticket the code owner or the App wrote, and a pull request naming none", () => {
    expect(verdict([issue(1, codeOwner.toUpperCase()), issue(2, APP_BOT)], codeOwner)).toEqual({
      approve: true,
      line: `approve: ticket #1 by ${codeOwner.toUpperCase()}, #2 by ${APP_BOT}`,
    });
    expect(verdict([], codeOwner).approve).toBe(true);
  });

  it("withholds for a stranger's ticket, an unknown author's and a user named like the App", () => {
    const issues = [issue(1, codeOwner), issue(2, "stranger"), issue(3, null)];
    expect(verdict(issues, codeOwner)).toEqual({
      approve: false,
      line: `withhold: ticket #2 by stranger, #3 by an unknown author: neither the code owner ${codeOwner} nor the App ${APP_BOT} wrote it`,
    });
    expect(verdict([issue(4, APP_BOT, "User")], codeOwner).approve).toBe(false);
    expect(verdict([issue(5, "other-app[bot]")], codeOwner).approve).toBe(false);
  });
});

describe("ticket author: the CLI and the Approve step of .github/workflows/protected-paths.yml", () => {
  let dir;
  let bin;
  let fakeNode;
  let cases = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-ticket-author-"));
    bin = join(dir, "bin");
    fakeNode = join(dir, "fake-node");
    mkdirSync(bin);
    mkdirSync(fakeNode);
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
    // Stands in for the verdict: prints $NODE_OUT verbatim and exits $NODE_CODE.
    const node = '#!/bin/sh\nprintf "%s" "$NODE_OUT"\nexit "$NODE_CODE"\n';
    writeFileSync(join(fakeNode, "node"), node, { mode: 0o755 });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const GH = [
    "#!/usr/bin/env bash",
    'printf "%s\\n" "$*" >> "$GH_LOG"',
    'case "$*" in',
    '  "api graphql "*) [ -z "$LINKED_FAIL" ] || exit 1; cat "$LINKED" ;;',
    '  "api repos/o/r/issues/"*) cat "$ISSUES/${2##*/}.json" 2>/dev/null || exit 1 ;;',
    '  "api --paginate repos/o/r/pulls/7/reviews") [ -z "$REVIEWS_FAIL" ] || exit 1; cat "$REVIEWS" ;;',
    '  "api -X PUT repos/o/r/pulls/7/reviews/"*"/dismissals -f event=DISMISS -f message="*)',
    '    [ -z "$DISMISS_FAIL" ] || exit 1 ;;',
    '  "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths") ;;',
    '  "api -X POST repos/o/r/pulls/7/reviews -f commit_id="*) echo \'{"id":99}\' ;;',
    '  *) echo "unexpected gh call: $*" >&2; exit 99 ;;',
    "esac",
    "",
  ].join("\n");
  const LABEL = "api -X POST repos/o/r/issues/7/labels -f labels[]=protected-paths";
  const APPROVAL =
    `api -X POST repos/o/r/pulls/7/reviews -f commit_id=${HEAD} -f event=APPROVE ` +
    "-f body=protected-paths: nothing needs a human merge (1 files checked at abcdef1)";
  const DISMISSAL = (id) => `api -X PUT repos/o/r/pulls/7/reviews/${String(id)}/dismissals`;
  const bot = (id, commit = HEAD) => ({
    id,
    user: { login: BOT },
    state: "APPROVED",
    commit_id: commit,
  });

  /** The `run: |` block of the workflow's Approve step. */
  function approveBlock() {
    const yaml = readFileSync(join(ROOT, ".github", "workflows", "protected-paths.yml"), "utf8");
    const run = yaml.indexOf("        run: |\n", yaml.indexOf("      - name: Approve\n"));
    const lines = [];
    for (const line of yaml.slice(run + "        run: |\n".length).split("\n")) {
      if (line !== "" && !line.startsWith("          ")) break;
      lines.push(line.slice(10));
    }
    return lines.join("\n");
  }

  /** GitHub's closing references of PR 7: `linked` as `[number, repo?]`, more when `more`. */
  function linkedAnswer(linked, more) {
    const nodes = linked.map(([number, nameWithOwner = REPO]) => ({
      number,
      repository: { nameWithOwner },
    }));
    const refs = { pageInfo: { hasNextPage: more }, nodes };
    return JSON.stringify({
      data: { repository: { pullRequest: { closingIssuesReferences: refs } } },
    });
  }

  /**
   * A case directory holding `pr`, the tickets `issues`, the PR's `reviews` and the tickets GitHub
   * links to it (`linked`, a full page when `more`), and its env with `extra` on top.
   */
  function setup(pr, { issues = [], reviews = [], linked = [], more = false, extra = {} }) {
    const temp = join(dir, `case-${String(++cases)}`);
    mkdirSync(join(temp, "issues"), { recursive: true });
    for (const each of issues) {
      writeFileSync(join(temp, "issues", `${String(each.number)}.json`), JSON.stringify(each));
    }
    writeFileSync(join(temp, "linked.json"), linkedAnswer(linked, more));
    writeFileSync(join(temp, "pr.json"), JSON.stringify(pr));
    writeFileSync(join(temp, "pr-files"), "README.md\0");
    writeFileSync(join(temp, "reviews.json"), JSON.stringify(reviews));
    const env = {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: join(temp, "summary.md"),
      GH_LOG: join(temp, "gh.log"),
      GH_TOKEN: "stub",
      REPO,
      PR: "7",
      DEFAULT_BRANCH: "main",
      EVENT_BASE: "main",
      ISSUES: join(temp, "issues"),
      LINKED: join(temp, "linked.json"),
      REVIEWS: join(temp, "reviews.json"),
      ...extra,
    };
    const read = (file) => {
      try {
        return readFileSync(join(temp, file), "utf8");
      } catch {
        return "";
      }
    };
    const calls = () => read("gh.log").split("\n").filter(Boolean);
    return { temp, env, read, calls };
  }

  function cli(pr, options = {}) {
    const { temp, env, calls } = setup(pr, options);
    const input = readFileSync(join(temp, "pr.json"));
    const result = spawnSync(process.execPath, [CLI], { cwd: ROOT, env, input, encoding: "utf8" });
    // The GraphQL query spans lines in the log; only `api repos/…` lines are ticket reads.
    const reads = calls().filter((call) => call.startsWith("api repos/"));
    return { code: result.status, out: result.stdout, reads };
  }

  /** Runs the Approve step; with `node` (`{ out, code }`) a stub stands in for the verdict. */
  function approveStep(pr, options = {}, node = null) {
    const stub = node === null ? {} : { NODE_OUT: node.out, NODE_CODE: String(node.code) };
    const { env, read, calls } = setup(pr, { ...options, extra: { ...options.extra, ...stub } });
    if (node !== null) env.PATH = `${fakeNode}:${env.PATH}`;
    const script = ["--noprofile", "--norc", "-eo", "pipefail", "-c", approveBlock()];
    const result = spawnSync("bash", script, { cwd: ROOT, env, encoding: "utf8" });
    const gh = calls()
      .filter((call) => call.startsWith("api -X"))
      .map((call) => (call.includes("/dismissals") ? call.split(" -f ")[0] : call));
    const out = result.stdout + result.stderr;
    return { code: result.status, out, gh, summary: read("summary.md") };
  }

  const ticketBranch = (n) => pull({ ref: `${branchPrefix}${String(n)}-x` });

  it("exits 0 for the owner's ticket and 1 for a stranger's, reading the tickets the PR names", () => {
    expect(cli(ticketBranch(7), { issues: [issue(7, codeOwner)] })).toEqual({
      code: 0,
      out: `approve: ticket #7 by ${codeOwner}\n`,
      reads: ["api repos/o/r/issues/7"],
    });
    const stranger = cli(pull({ body: "Closes #8" }), { issues: [issue(8, "stranger")] });
    expect(stranger.code).toBe(1);
    expect(stranger.out).toMatch(/^withhold: ticket #8 by stranger: /);
  });

  it("judges the tickets GitHub links to the PR, this repository's only", () => {
    const linked = [[8], [9, "other/repo"]];
    const result = cli(pull(), { issues: [issue(8, "stranger")], linked });
    expect(result).toMatchObject({ code: 1, reads: ["api repos/o/r/issues/8"] });
    expect(result.out).toMatch(/^withhold: ticket #8 by stranger: /);
  });

  it("withholds when the links, a ticket or the PR number cannot be read, or too many are named", () => {
    const out = (pr, options) => cli(pr, options).out;
    expect(out(ticketBranch(9), {})).toBe("withhold: cannot read ticket #9 of o/r\n");
    expect(out(pull(), { extra: { LINKED_FAIL: "1" } })).toBe(
      "withhold: cannot read the closing references of PR #7\n",
    );
    expect(out(pull(), { more: true })).toBe(
      "withhold: the closing references of PR #7 are incomplete or unreadable\n",
    );
    expect(out(pull(), { extra: { PR: "7 " } })).toBe('withhold: PR is not a number: "7 "\n');
    const body = Array.from({ length: MAX_TICKETS + 1 }, (_, i) => `Closes #${String(i + 1)}`);
    expect(cli(pull({ body: body.join("\n") }))).toEqual({
      code: 1,
      out: `withhold: the pull request names ${String(MAX_TICKETS + 1)} tickets, more than ${String(MAX_TICKETS)}\n`,
      reads: [],
    });
  });

  it("approves the head of a PR whose ticket the App wrote", () => {
    const result = approveStep(ticketBranch(7), { issues: [issue(7, APP_BOT)] });
    expect(result).toMatchObject({ code: 0, out: "approved abcdef1\n", gh: [APPROVAL] });
  });

  it("withholds approval for a stranger's ticket and withdraws only the bot's earlier approvals", () => {
    const owner = { id: 13, user: { login: codeOwner }, state: "APPROVED", commit_id: HEAD };
    const options = { issues: [issue(8, "stranger")], reviews: [bot(11, OLD), bot(12), owner] };
    const result = approveStep(pull({ body: "Fixes #8" }), options);
    expect(result.code).toBe(0);
    expect(result.out).toContain("withhold: ticket #8 by stranger: ");
    expect(result.out).toContain("::notice::not approved at abcdef1: ");
    expect(result.gh).toEqual([DISMISSAL(11), DISMISSAL(12)]);
    expect(result.summary).toContain("## Approval withheld");
  });

  it.each([
    ["exits 0 with another line", { out: "approved\n", code: 0 }],
    ["exits 0 with two approve lines", { out: "approve: a\napprove: b\n", code: 0 }],
    ["exits 0 without output", { out: "", code: 0 }],
    ["exits 1 with an approve line", { out: "approve: a\n", code: 1 }],
  ])("withholds when the verdict %s, and withdraws the bot's approval", (_name, node) => {
    const result = approveStep(pull(), { reviews: [bot(12)] }, node);
    expect(result).toMatchObject({ code: 0, gh: [DISMISSAL(12)] });
    expect(result.summary).toContain("## Approval withheld");
  });

  it("fails and labels the PR when the bot's approvals cannot be listed or withdrawn", () => {
    const stranger = { issues: [issue(8, "stranger")], reviews: [bot(12)] };
    const pr = pull({ body: "Closes #8" });
    const unlisted = approveStep(pr, { ...stranger, extra: { REVIEWS_FAIL: "1" } });
    expect(unlisted).toMatchObject({ code: 1, gh: [LABEL] });
    expect(unlisted.out).toContain("::error::could not list the reviews of PR #7");
    const kept = approveStep(pr, { ...stranger, extra: { DISMISS_FAIL: "1" } });
    expect(kept).toMatchObject({ code: 1, gh: [DISMISSAL(12), LABEL] });
    expect(kept.out).toContain("::error::could not dismiss approval 12 of github-actions[bot]");
  });
});
