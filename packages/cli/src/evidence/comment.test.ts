import { describe, expect, it } from "vitest";
import { commentEvidence } from "./comment.ts";
import type { CommentOptions } from "./comment.ts";

const RUN = "https://github.com/acme/x/actions/runs/42/artifacts/";
const LIST = "/repos/acme/x/issues/9/comments";
const MARKER = "<!-- aletha:evidence-page -->";
const BOT = { login: "github-actions[bot]", type: "Bot" };
const ENV = {
  GITHUB_TOKEN: "test-token",
  GITHUB_REPOSITORY: "acme/x",
  GITHUB_RUN_ID: "42",
};
const OPTIONS = { pageUrl: `${RUN}7`, sha: "a".repeat(40), pr: "9" };

/** Runs the command against an API whose comment pages are `pages`; what it sent and printed. */
async function comment(
  change: Partial<CommentOptions> = {},
  pages: readonly (readonly object[])[] = [[]],
  env: Record<string, string> = ENV,
) {
  const sent: { method: string; path: string; body: string }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const code = await commentEvidence(
    { ...OPTIONS, ...change },
    {
      env,
      fetch: (url, init) => {
        const page = Number(url.searchParams.get("page") ?? "1");
        const raw = typeof init.body === "string" ? init.body : '{"body":""}';
        const { body } = JSON.parse(raw) as { body: string };
        sent.push({ method: String(init.method), path: url.pathname, body });
        if (init.method !== "GET") return Promise.resolve(new Response('{"id":5}'));
        const next = `<https://api.github.com${LIST}?page=${String(page + 1)}>; rel="next"`;
        const headers: Record<string, string> = page < pages.length ? { link: next } : {};
        return Promise.resolve(new Response(JSON.stringify(pages[page - 1]), { headers }));
      },
      now: () => 0,
      log: (line) => out.push(line),
      error: (line) => err.push(line),
    },
  );
  return { code, out, err, sent };
}

describe("aletha evidence comment", () => {
  it.each([
    ["another run's", { pageUrl: "https://github.com/acme/x/actions/runs/1/artifacts/7" }],
    ["another repository's", { pageUrl: "https://github.com/evil/x/actions/runs/42/artifacts/7" }],
    ["another host's", { pageUrl: "https://evil.test/acme/x/actions/runs/42/artifacts/7" }],
    ["one with text after it:", { pageUrl: `${RUN}7 @everyone` }],
  ])("refuses a foreign page URL before any request: %s", async (_whose, change) => {
    const { code, sent, err } = await comment(change);
    expect([code, sent]).toEqual([1, []]);
    expect(err).toEqual([expect.stringContaining(`the page URL must be ${RUN}<id>`)]);
  });

  it("refuses a foreign page's companions: a bad commit, pull request, repository and no token", async () => {
    for (const change of [{ sha: "abc" }, { pr: "9/../../x" }]) {
      expect(await comment(change)).toMatchObject({ code: 1, sent: [] });
    }
    for (const env of [
      { ...ENV, GITHUB_REPOSITORY: "acme/.." },
      { ...ENV, GITHUB_TOKEN: "" },
    ]) {
      expect(await comment({}, [[]], env)).toMatchObject({ code: 1, sent: [] });
    }
  });

  it("creates one comment that links the page, built from ids", async () => {
    const { code, sent } = await comment();
    expect(code).toBe(0);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET ${LIST}`,
      `POST ${LIST}`,
    ]);
    expect(sent[1]?.body.startsWith(`${MARKER}\n`)).toBe(true);
    expect(sent[1]?.body).toContain(`](${RUN}7) of \`aaaaaaa\``);
  });

  it("updates its own comment on a later page, never another author's with the marker", async () => {
    const theirs = { id: 1, body: `${MARKER}\nmine`, user: { login: "mallory", type: "User" } };
    const own = { id: 2, body: `${MARKER}\nold`, user: BOT };
    const updated = await comment({}, [[theirs], [own]]);
    expect(updated.sent.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/repos/acme/x/issues/comments/2",
    });
    const alone = await comment({}, [[theirs]]);
    expect(alone.sent.at(-1)).toMatchObject({ method: "POST", path: LIST });
  });

  it("without a page updates its own comment and creates none", async () => {
    const own = { id: 2, body: `${MARKER}\nold`, user: BOT };
    const { sent } = await comment({ pageUrl: "" }, [[own]]);
    expect(sent.at(-1)?.method).toBe("PATCH");
    expect(sent.at(-1)?.body).toContain("No evidence page for `aaaaaaa`");
    expect((await comment({ pageUrl: "" })).sent.map(({ method }) => method)).toEqual(["GET"]);
  });
});
