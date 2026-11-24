import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { BOT, MARKER, artifactId, commentBody, evidenceCommentId } from "./evidence-comment.mjs";

const CLI = join(ROOT, "tools", "ci", "evidence-comment.mjs");
const REPO = "AlxBiermann/trellis";
const RUN = "45210000001";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const URL = `https://github.com/${REPO}/actions/runs/${RUN}/artifacts/4815162342`;

const temp = mkdtempSync(join(tmpdir(), "trellis-evidence-comment-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** The event payload of a pull request at `sha`, as a file. */
function eventFile(sha) {
  const path = join(temp, `event-${String(sha).slice(0, 12)}.json`);
  writeFileSync(path, JSON.stringify({ pull_request: { number: 7, head: { sha } } }));
  return path;
}

/** Runs the CLI with only the variables the job passes (no inherited GITHUB_* or GH_*). */
function cli(args, { pageUrl = URL, sha = SHA, input } = {}) {
  const env = {
    PATH: process.env.PATH ?? "",
    PAGE_URL: pageUrl,
    GITHUB_REPOSITORY: REPO,
    GITHUB_RUN_ID: RUN,
    GITHUB_EVENT_PATH: eventFile(sha),
  };
  const result = spawnSync(process.execPath, [CLI, ...args], { env, input, encoding: "utf8" });
  return { code: result.status, out: result.stdout, err: result.stderr };
}

const comment = (id, login, body, type = login.endsWith("[bot]") ? "Bot" : "User") => ({
  id,
  user: { login, type },
  body,
});

describe("evidence-comment.mjs body", () => {
  it("links an artifact of this repository and run, with the marker, short SHA and retention", () => {
    const { code, out, err } = cli(["body"]);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out.split("\n")[0]).toBe(MARKER);
    expect(out).toContain(`[Open the evidence page](${URL}) of \`0123456\``);
    expect(out).toContain("kept 30 days");
  });

  it("without a page says this head has none, with the marker and no URL", () => {
    const { code, out } = cli(["body"], { pageUrl: "" });
    expect(code).toBe(0);
    expect(out.startsWith(`${MARKER}\n`)).toBe(true);
    expect(out).toContain("uploaded no evidence page for `0123456`");
    expect(out).not.toMatch(/https?:/);
  });

  it.each([
    ["another repository", URL.replace("AlxBiermann/trellis", "AlxBiermann/other")],
    ["another run id", URL.replace(RUN, "45210000002")],
    ["a non-numeric artifact id", URL.replace("4815162342", "48151x2342")],
    ["an empty artifact id", URL.replace("4815162342", "")],
    ["http:", URL.replace("https:", "http:")],
    ["another host", URL.replace("github.com", "github.com.evil.example")],
    ["trailing text", `${URL}/../../../../pulls`],
    ["a trailing space", `${URL} `],
    ["an embedded newline", `${URL}\n[x](https://evil.example)`],
    ["a newline before the id", URL.replace("/4815162342", "/\n4815162342")],
  ])("refuses %s with exit 1 and prints no body", (_name, pageUrl) => {
    const { code, out, err } = cli(["body"], { pageUrl });
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toMatch(/^evidence comment: the page URL is not an artifact of run 45210000001 /);
  });

  it.each([
    ["short", "0123456"],
    ["upper case", SHA.toUpperCase()],
    ["with a newline", `${SHA}\n`],
    ["missing", null],
  ])("refuses a head SHA that is %s", (_name, sha) => {
    for (const pageUrl of [URL, ""]) {
      const { code, out, err } = cli(["body"], { pageUrl, sha });
      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toMatch(/^evidence comment: the head SHA is not 40 hex digits/);
    }
  });

  it("refuses a malformed repository or run id before it reads the URL", () => {
    expect(() => artifactId(URL, "AlxBiermann/trellis/x", RUN)).toThrow(/GITHUB_REPOSITORY/);
    expect(() => artifactId(URL, REPO, "")).toThrow(/GITHUB_RUN_ID/);
    expect(artifactId(URL, REPO, RUN)).toBe("4815162342");
  });

  it("builds the link from the run and artifact ids only", () => {
    const body = commentBody({ pageUrl: URL, repo: REPO, runId: RUN, headSha: SHA });
    expect(body.match(/https:\/\/[^)\s]+/g)).toEqual([URL]);
  });
});

describe("evidence-comment.mjs find", () => {
  const pages = [
    [
      comment(1, "AlxBiermann", `${MARKER}\nlooks like ours`),
      comment(2, BOT, "protected-paths: an unmarked bot comment"),
      comment(3, BOT, `quoted: ${MARKER}`),
    ],
    [comment(4, BOT, `${MARKER}\n### Evidence page`), comment(5, BOT, `${MARKER}\nlater`)],
  ];

  it("returns the first marked comment of github-actions[bot] across pages", () => {
    expect(evidenceCommentId(pages)).toBe(4);
    const { code, out } = cli(["find"], { input: JSON.stringify(pages) });
    expect(code).toBe(0);
    expect(out).toBe("4\n");
  });

  it("ignores a marked comment of another author and an unmarked bot comment", () => {
    expect(evidenceCommentId([pages[0]])).toBeNull();
    expect(evidenceCommentId([[comment(6, BOT, `${MARKER}\nx`, "User")]])).toBeNull();
    expect(evidenceCommentId([[{ ...comment(7, BOT, `${MARKER}\nx`), id: "7" }]])).toBeNull();
    expect(evidenceCommentId([])).toBeNull();
    const { code, out } = cli(["find"], { input: JSON.stringify([pages[0]]) });
    expect(code).toBe(0);
    expect(out).toBe("");
  });

  it("refuses input that is not a list of pages", () => {
    for (const input of ["", "{}", "[{}]", JSON.stringify(pages[1])]) {
      const { code, out } = cli(["find"], { input });
      expect(code, input).toBe(1);
      expect(out).toBe("");
    }
  });
});

describe("evidence-comment.mjs usage", () => {
  it.each([[[]], [["post"]], [["body", "extra"]]])("refuses %j", (args) => {
    const { code, err } = cli(args);
    expect(code).toBe(1);
    expect(err).toBe("usage: node tools/ci/evidence-comment.mjs body|find\n");
  });
});
