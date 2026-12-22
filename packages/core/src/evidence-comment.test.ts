import { describe, expect, it } from "vitest";
import { evidenceCommentBody, evidenceCommentId } from "./index.ts";

const RUN = "https://github.com/acme/x/actions/runs/42/artifacts/";
const INPUT = {
  pageUrl: `${RUN}7`,
  server: "https://github.com",
  repo: "acme/x",
  runId: "42",
  headSha: "a".repeat(40),
};
const MARKER = "<!-- aletha:evidence-page -->";
const BOT = { login: "github-actions[bot]", type: "Bot" };

describe("the evidence comment", () => {
  it("links the artifact, and without a page links nothing", () => {
    expect(evidenceCommentBody(INPUT)).toContain(
      `[Open the evidence page](${RUN}7) of \`aaaaaaa\``,
    );
    expect(evidenceCommentBody({ ...INPUT, pageUrl: "" })).not.toMatch(/https?:/);
  });

  it.each([
    ["another run", { pageUrl: "https://github.com/acme/x/actions/runs/43/artifacts/7" }],
    ["another repository", { pageUrl: "https://github.com/evil/x/actions/runs/42/artifacts/7" }],
    [
      "another host",
      { pageUrl: "https://github.com.evil.test/acme/x/actions/runs/42/artifacts/7" },
    ],
    ["text after the id", { pageUrl: `${RUN}7) @all [x](https://evil.test` }],
    ["no artifact id", { pageUrl: RUN }],
    ["a server with a path", { server: "https://github.com/x" }],
    ["a repository with a path", { repo: "acme/x/y" }],
    ["a run id that is no number", { runId: "42/.." }],
    ["a short head commit", { headSha: "aaaaaaa" }],
  ])("refuses %s", (_what, change) => {
    expect(() => evidenceCommentBody({ ...INPUT, ...change })).toThrow(/must be /);
  });

  it("finds the bot's own comment only", () => {
    const body = `${MARKER}\n### Evidence page`;
    const comments = [
      null,
      { id: 1, body, user: { login: "mallory", type: "User" } },
      { id: 2, body, user: { login: "github-actions[bot]", type: "User" } },
      { id: 3, body: `> ${body}`, user: BOT },
      { id: 4, body, user: BOT },
      { id: 5, body, user: BOT },
    ];
    expect(evidenceCommentId(comments)).toBe(4);
    expect(evidenceCommentId(comments.slice(0, 4))).toBeNull();
  });
});
