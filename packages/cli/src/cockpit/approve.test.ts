import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVIDENCE_REVIEW_MARKER } from "@aletha/core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { REVIEWER, liveGithub } from "../../../../fixtures/cockpit/live.ts";
import { HOSTILE, SCENE_DAY, buildScene } from "../../../../fixtures/cockpit/scene.ts";
import { branchChangeKey } from "../evidence/index.ts";
import type { FetchFn } from "../github/index.ts";
import { metricsHistory } from "../testing/index.ts";
import { submitReview } from "./approve.ts";
import type { ReviewAsk } from "./approve.ts";

const TOKEN = "test-token-77aa-of-the-reviewer";
const { ENV } = metricsHistory();
let scene = "";
let dir = "";
let heads: Record<number, string> = {};
let github: ReturnType<typeof liveGithub>;

const git = (...args: string[]) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  }).trim();

beforeAll(() => {
  scene = mkdtempSync(join(tmpdir(), "aletha-approve-"));
  heads = buildScene({ dir: scene, env: ENV, keyOf: (root) => branchChangeKey(root) });
});
afterAll(() => {
  rmSync(scene, { recursive: true, force: true });
});
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "aletha-approve-"));
  cpSync(scene, dir, { recursive: true });
  github = liveGithub(dir);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const pull = (number: number) => {
  const found = github.now.pulls.find((candidate) => candidate.number === number);
  if (found === undefined) throw new Error(`no #${String(number)} in the scene`);
  return found;
};

/** Sends the judgement of #11 as its page would, with `extra` changed; what came of it. */
async function submit(extra: Partial<ReviewAsk> = {}, token = TOKEN) {
  const calls: string[] = [];
  const stub: FetchFn = (url, init) => {
    const method = init.method ?? "GET";
    calls.push(`${method} ${url.pathname}`);
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${token}`);
    const body = typeof init.body === "string" ? init.body : "";
    const path = decodeURIComponent(`${url.pathname}${url.search}`);
    const answer = github.answer(method, path, body);
    if (answer === null) return Promise.reject(new Error("socket hang up"));
    const text = answer.raw ?? JSON.stringify(answer.json);
    return Promise.resolve(new Response(text, { status: answer.status }));
  };
  const silent = () => undefined;
  const number = extra.number ?? 11;
  const ask = { number, decision: "approve", head: heads[number] ?? "", base: "main", note: "" };
  const result = await submitReview(
    { ...(ask as ReviewAsk), ...extra },
    { root: dir, repo: "acme/widgets", apiUrl: "https://api.github.com" },
    {
      cwd: dir,
      env: { GITHUB_TOKEN: token },
      fetch: stub,
      now: () => new Date(`${SCENE_DAY}T12:00:00Z`),
      wait: () => Promise.resolve(),
      log: silent,
      error: silent,
    },
  );
  return { result, calls, sent: github.now.sent };
}

const reasons = ({ result }: Awaited<ReturnType<typeof submit>>) => {
  if ("sent" in result) return `sent: ${result.sent}`;
  return Object.values(result).flat().join("\n");
};

describe("a judgement on the evidence", () => {
  it("is one approval of the head that was shown, with the marker, the criteria and the digest", async () => {
    const { result, calls, sent } = await submit();
    expect(result).toEqual({
      sent: "https://github.com/acme/widgets/pull/11#pullrequestreview-9011",
    });
    expect(sent).toHaveLength(1);
    const [review] = sent;
    expect([review?.number, review?.commit_id, review?.event]).toEqual([11, heads[11], "APPROVE"]);
    const record = execFileSync(
      "git",
      ["show", `${heads[11] ?? ""}:.aletha/evidence/111/evidence.json`],
      { cwd: dir },
    );
    const lines = review?.body.split("\n") ?? [];
    expect(lines[0]).toBe(EVIDENCE_REVIEW_MARKER);
    expect(lines).toContain("- P1: `The greeting names the visitor`");
    expect(lines).toContain("- P2: `An empty name is refused`");
    expect(review?.body).toContain(createHash("sha256").update(record).digest("hex"));
    // Nothing but the review is written, and the last look comes right before it.
    expect(calls.filter((call) => !call.startsWith("GET "))).toEqual([
      "POST /graphql",
      "POST /repos/acme/widgets/pulls/11/reviews",
    ]);
    expect(calls.slice(-2)).toEqual([
      "GET /repos/acme/widgets/pulls/11",
      "POST /repos/acme/widgets/pulls/11/reviews",
    ]);
  });

  it.each([
    { decision: "approve", note: "" },
    { decision: "request-changes", note: "Name the visitor." },
  ] as const)("is not sent again after an answer that got lost: $decision", async (ask) => {
    github.now.creates = "lost";
    await submit(ask);
    github.now.creates = "yes";
    const again = await submit(ask);
    expect(again.result).toHaveProperty("standing");
    expect(reasons(again)).toMatch(/of the head [0-9a-f]{10} already; it may be yours/);
    expect(reasons(again)).not.toContain("No review was created");
    expect(again.sent).toHaveLength(1);
  });

  it("can ask for changes with the reviewer's sentence", async () => {
    const note = "The greeting needs the visitor's title.";
    const { sent } = await submit({ decision: "request-changes", note: ` ${note} ` });
    expect(sent[0]?.event).toBe("REQUEST_CHANGES");
    expect(sent[0]?.body.split("\n")).toEqual(
      expect.arrayContaining([EVIDENCE_REVIEW_MARKER, note]),
    );
  });

  it("quotes a criterion so that nothing in it acts under the reviewer's name", async () => {
    const { sent } = await submit({ number: 16 });
    const line = sent[0]?.body.split("\n").find((candidate) => candidate.startsWith("- P1: "));
    expect(line).toMatch(/^- P1: `[^`]+`$/);
    expect(line).toContain(HOSTILE.slice(0, 25));
    expect(line).not.toMatch(/[\u001b\u202e]/);
  });
});

/** Changes the world between the page and the click; what is refused then, and why. */
const REFUSED: readonly (readonly [string, () => void, string, Partial<ReviewAsk>?])[] = [
  [
    "a head that moved",
    () => {
      pull(11).headSha = "e".repeat(40);
    },
    "The head moved from",
  ],
  [
    "a head that moves while the rest is read",
    () => {
      github.now.beforeLast = () => {
        pull(11).headSha = "e".repeat(40);
      };
    },
    "The head moved from",
  ],
  [
    "another base branch",
    () => {
      pull(11).base = "release";
    },
    "The base branch is release now, not main",
  ],
  [
    "evidence that went stale, since main took a part of the change",
    () => {
      git("checkout", "-q", "main");
      git("merge", "-q", "--no-ff", "--no-commit", `${heads[11] ?? ""}~1`);
      git("reset", "-q", "README.md");
      git("checkout", "-q", "--", "README.md");
      git("commit", "-q", "-m", "a part of it");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
    },
    "is stale: it ran on another change",
  ],
  [
    "a check that turned red",
    () => {
      pull(11).checks = pull(11).checks.map((check) => ({ ...check, conclusion: "failure" }));
    },
    "red: ",
  ],
  [
    "a check that runs again",
    () => {
      pull(11).checks = pull(11).checks.map((check) => ({ ...check, conclusion: null }));
    },
    "not finished: ",
  ],
  [
    "a path the snapshot did not know",
    () => {
      pull(11).files.push("src/migrations/0003.sql");
    },
    "needs a look at the diff: src/migrations/0003.sql",
  ],
  [
    "a path GitHub's policy protects by now, and the clone's not yet",
    () => {
      const policy = git("show", "main:.aletha/policy.json");
      github.now.files[".aletha/policy.json"] = policy.replace("**/migrations/**", "src/**");
    },
    "needs a look at the diff: src/greeting.txt",
  ],
  [
    "a policy that is no policy",
    () => {
      github.now.files[".aletha/policy.json"] = "{";
    },
    ".aletha/policy.json on origin/main is missing or not JSON",
  ],
  [
    "a change another person asked for",
    () => {
      pull(11).reviews.push({ state: "CHANGES_REQUESTED", commit: heads[11] ?? "" });
    },
    "a change is requested at this head",
  ],
  [
    "a base branch the clone does not have yet",
    () => {
      github.now.main = "d".repeat(40);
    },
    "git fetch origin main",
  ],
  [
    "a draft",
    () => {
      pull(11).draft = true;
    },
    "it is a draft",
  ],
  [
    "the reviewer's own pull request",
    () => {
      github.now.author = REVIEWER;
    },
    "This is your own pull request",
  ],
  [
    "an account that is no person",
    () => {
      github.now.viewer = { id: REVIEWER, type: "Bot" };
    },
    "does not belong to a person",
  ],
  [
    "a pull request that is not there",
    () => {
      github.now.pulls.splice(0);
    },
    "Could not resolve to a PullRequest",
  ],
  ["evidence that was never enough", () => undefined, "P2 has no proof", { number: 12 }],
  [
    "a request without a sentence",
    () => undefined,
    "needs one sentence",
    { decision: "request-changes", note: "  " },
  ],
  [
    "a request with several lines",
    () => undefined,
    "needs one sentence",
    { decision: "request-changes", note: "a\nb" },
  ],
];

describe("nothing is sent", () => {
  it.each(REFUSED.map((row) => ({ row, name: row[0] })))("for $name", async ({ row }) => {
    const [, change, reason, extra = {}] = row;
    change();
    const outcome = await submit(extra);
    expect(reasons(outcome)).toContain(reason);
    expect(reasons(outcome)).toContain("No review was created.");
    expect(outcome.sent).toEqual([]);
    expect(outcome.calls.filter((call) => call.endsWith("/reviews"))).toEqual([]);
  });

  it.each(["ghs_installation", "ghu_app-for-a-person"])(
    "with an App's token (%s), and nothing is asked either",
    async (token) => {
      const outcome = await submit({}, token);
      expect(reasons(outcome)).toContain("An approval is a person's act");
      expect(outcome.calls).toEqual([]);
    },
  );
});

describe("GitHub's answer to the review", () => {
  it("that refuses it is told", async () => {
    github.now.creates = "refused";
    const outcome = await submit();
    expect(reasons(outcome)).toContain("422 Review cannot be submitted");
    expect(reasons(outcome)).toContain("No review was created.");
  });

  it.each(["lost", "cut", "page", "bare", "broken"] as const)(
    "that says nothing of the review (%s) is not taken for a refusal, and the call is not repeated",
    async (creates) => {
      github.now.creates = creates;
      const outcome = await submit();
      expect(outcome.result).toHaveProperty("unknown");
      expect(reasons(outcome)).toContain("it may be there or not");
      expect(reasons(outcome)).not.toContain("No review was created.");
      expect(outcome.sent).toHaveLength(1);
    },
  );
});
