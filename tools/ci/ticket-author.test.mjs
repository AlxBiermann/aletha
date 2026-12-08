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

  it("reads closing keywords in every spelling GitHub takes, and the ticket branch", () => {
    const body = [
      "Closes #12",
      "fixes: o/r#13 and RESOLVED https://github.com/o/r/issues/14",
      "fix #12",
    ].join("\n");
    expect(numbers(pull({ body, ref: `${branchPrefix}9-topic` }))).toEqual([9, 12, 13, 14]);
  });

  it("ignores other repositories, bare mentions and branches that name no ticket", () => {
    const body = "Closes other/repo#3, see #4, prefixes #5, closes https://github.com/x/y/issues/6";
    expect(numbers(pull({ body, ref: `${branchPrefix}x-7` }))).toEqual([]);
    expect(numbers({})).toEqual([]);
    expect(numbers(pull({ ref: `topic/${branchPrefix}8-x` }))).toEqual([]);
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
  let cases = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "aletha-ticket-author-"));
    bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const GH = [
    "#!/usr/bin/env bash",
    'printf "%s\\n" "$*" >> "$GH_LOG"',
    'case "$*" in',
    '  "api repos/o/r/issues/"*) cat "$ISSUES/${2##*/}.json" 2>/dev/null || exit 1 ;;',
    '  "api --paginate repos/o/r/pulls/7/reviews") cat "$REVIEWS" ;;',
    '  "api -X PUT repos/o/r/pulls/7/reviews/"*"/dismissals -f event=DISMISS -f message="*) ;;',
    '  "api -X POST repos/o/r/pulls/7/reviews -f commit_id="*) echo \'{"id":99}\' ;;',
    '  *) echo "unexpected gh call: $*" >&2; exit 99 ;;',
    "esac",
    "",
  ].join("\n");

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

  /** A case directory holding `pr`, the tickets `issues` and the PR's `reviews`, and its env. */
  function setup(pr, issues, reviews = []) {
    const temp = join(dir, `case-${String(++cases)}`);
    mkdirSync(join(temp, "issues"), { recursive: true });
    for (const each of issues) {
      writeFileSync(join(temp, "issues", `${String(each.number)}.json`), JSON.stringify(each));
    }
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
      REVIEWS: join(temp, "reviews.json"),
    };
    const read = (file) => {
      try {
        return readFileSync(join(temp, file), "utf8");
      } catch {
        return "";
      }
    };
    return { temp, env, read };
  }

  function cli(pr, issues) {
    const { temp, env, read } = setup(pr, issues);
    const result = spawnSync(process.execPath, [CLI], {
      cwd: ROOT,
      env,
      input: readFileSync(join(temp, "pr.json")),
      encoding: "utf8",
    });
    return { code: result.status, out: result.stdout, calls: read("gh.log") };
  }

  function approveStep(pr, issues, reviews) {
    const { env, read } = setup(pr, issues, reviews);
    const result = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", approveBlock()],
      {
        cwd: ROOT,
        env,
        encoding: "utf8",
      },
    );
    const gh = read("gh.log")
      .split("\n")
      .filter((call) => call.startsWith("api -X"));
    return {
      code: result.status,
      out: result.stdout + result.stderr,
      gh,
      summary: read("summary.md"),
    };
  }

  const ticketBranch = (n) => pull({ ref: `${branchPrefix}${String(n)}-x` });

  it("exits 0 for the owner's ticket and 1 for a stranger's, reading the tickets the PR names", () => {
    expect(cli(ticketBranch(7), [issue(7, codeOwner)])).toMatchObject({
      code: 0,
      out: `approve: ticket #7 by ${codeOwner}\n`,
      calls: "api repos/o/r/issues/7\n",
    });
    const stranger = cli(pull({ body: "Closes #8" }), [issue(8, "stranger")]);
    expect(stranger.code).toBe(1);
    expect(stranger.out).toMatch(/^withhold: ticket #8 by stranger: /);
  });

  it("withholds when a ticket cannot be read or the PR names too many", () => {
    expect(cli(ticketBranch(9), [])).toMatchObject({
      code: 1,
      out: "withhold: cannot read ticket #9 of o/r\n",
    });
    const body = Array.from({ length: MAX_TICKETS + 1 }, (_, i) => `Closes #${String(i + 1)}`);
    expect(cli(pull({ body: body.join("\n") }), [])).toMatchObject({
      code: 1,
      out: `withhold: the pull request names ${String(MAX_TICKETS + 1)} tickets, more than ${String(MAX_TICKETS)}\n`,
      calls: "",
    });
  });

  it("approves the head of a PR whose ticket the App wrote", () => {
    const result = approveStep(ticketBranch(7), [issue(7, APP_BOT)], []);
    expect(result).toMatchObject({ code: 0, out: "approved abcdef1\n" });
    expect(result.gh).toEqual([
      `api -X POST repos/o/r/pulls/7/reviews -f commit_id=${HEAD} -f event=APPROVE ` +
        "-f body=protected-paths: nothing needs a human merge (1 files checked at abcdef1)",
    ]);
  });

  it("withholds approval for a stranger's ticket and withdraws only the bot's earlier approvals", () => {
    const reviews = [
      { id: 11, user: { login: BOT }, state: "APPROVED", commit_id: OLD },
      { id: 12, user: { login: BOT }, state: "APPROVED", commit_id: HEAD },
      { id: 13, user: { login: codeOwner }, state: "APPROVED", commit_id: HEAD },
    ];
    const result = approveStep(pull({ body: "Fixes #8" }), [issue(8, "stranger")], reviews);
    expect(result.code).toBe(0);
    expect(result.out).toContain("withhold: ticket #8 by stranger: ");
    expect(result.out).toContain("::notice::not approved at abcdef1: ");
    expect(result.gh.map((call) => call.split(" -f ")[0])).toEqual([
      "api -X PUT repos/o/r/pulls/7/reviews/11/dismissals",
      "api -X PUT repos/o/r/pulls/7/reviews/12/dismissals",
    ]);
    expect(result.summary).toContain("## Approval withheld");
  });
});
