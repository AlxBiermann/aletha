import { describe, expect, it } from "vitest";
import { judgeHead } from "./cockpit-head.ts";
import type { HeadFolder, HeadIo } from "./cockpit-head.ts";
import { html } from "./cockpit-html.ts";
import { renderReviewQueue } from "./cockpit-queue-page.ts";
import { renderEvidenceView } from "./cockpit-review.ts";
import type { EvidenceViewInput, MediaView } from "./cockpit-review.ts";
import type { OpenPull, OpenSnapshot } from "./cockpit-snapshot.ts";
import { parsePolicy } from "./policy.ts";
import { reviewQueue } from "./review-queue.ts";

const HEAD = "a".repeat(40);
const KEY = "c".repeat(64);
const DIR = ".aletha/evidence/70";
const HOSTILE =
  '<script>alert(1)</script><img src=x onerror=alert(1)> [go](javascript:alert(1)) https://evil.example \u001b[31mred\u001b[0m\u202Etxt "q"';

const policy = parsePolicy({
  schema: 1,
  board: { repo: "acme/widgets" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 3 },
  codeOwner: "acme-owner",
  protectedPaths: ["**/migrations/**"],
  agentPaths: ["src/**"],
  autoMerge: { enabled: false, mode: "native", method: "squash" },
});

const io: HeadIo = {
  strip: (text) => text,
  match: (pattern, text) => {
    const index = text.indexOf(pattern);
    return index === -1 ? null : { index, length: pattern.length };
  },
};

const run = (id: string, extra: object = {}) => ({
  id,
  claim: `claim of ${id}`,
  command: `node prove.mjs ${id}`,
  expectExit: 0,
  exitCode: 0,
  transcript: `${DIR}/${id}.txt`,
  sourceHash: KEY,
  changeHash: KEY,
  ...extra,
});

const artifacts = [
  { kind: "video", path: ".aletha/.cache/drive/a/walk.webm" },
  { kind: "screenshot", path: ".aletha/.cache/drive/a/end.png" },
];

interface Scene {
  readonly runs?: readonly ReturnType<typeof run>[];
  readonly criteria?: readonly string[];
  readonly texts?: Readonly<Record<string, string>>;
  readonly pull?: Partial<OpenPull>;
  readonly media?: MediaView;
  readonly decision?: EvidenceViewInput["decision"];
  /** True: the folder has no `criteria.json`. */
  readonly unfrozen?: boolean;
  /** False: the clone lacks the head. */
  readonly cloned?: boolean;
}

/** The evidence view and the queue page of one pull request, judged as the product judges it. */
function pagesOf(scene: Scene = {}) {
  const { runs = [run("P1", { artifacts }), run("P2")], criteria = ["one", "two"] } = scene;
  const texts: Record<string, string> = {
    "evidence.json": JSON.stringify({ schema: 1, issue: 70, runs }),
    "criteria.json": JSON.stringify({
      criteria: criteria.map((text, i) => `- [ ] **P${String(i + 1)}** ${text}`).join("\n"),
    }),
    ...Object.fromEntries(runs.map(({ id }) => [`${id}.txt`, `output of ${id}\n`])),
    ...scene.texts,
  };
  if (scene.unfrozen === true) delete texts["criteria.json"];
  const entries = Object.keys(texts).map((name) => ({ name, isFile: true }));
  const folder: HeadFolder = { issue: 70, texts, entries };
  const pull: OpenPull = {
    number: 7,
    title: "A change",
    headSha: HEAD,
    headBranch: "agent/70-change",
    base: "main",
    draft: false,
    createdAt: "2026-12-18T09:00:00Z",
    author: "bot",
    files: ["src/a.ts"],
    renamed: [],
    checks: [{ name: "gate", conclusion: "success", counts: null }],
    reviews: [],
    unresolvedThreads: 0,
    autoMerge: false,
    evidencePage: null,
    ticket: { number: 70, author: "member" },
    evidence: {
      state: "valid",
      proofs: runs.map(({ id, exitCode, expectExit }) => ({
        id,
        exitCode,
        expectExit,
        changeHash: KEY,
        media: 0,
      })),
    },
    ...scene.pull,
  };
  const head =
    scene.cloned === false ? null : judgeHead({ paths: pull.files, key: KEY }, folder, io);
  const open: OpenSnapshot = {
    schema: 1,
    repo: "acme/widgets",
    url: "https://github.com/acme/widgets",
    defaultBranch: "main",
    fetchedAt: "2026-12-21T08:00:00Z",
    pulls: [pull],
  };
  const heads = new Map(head === null ? [] : [[7, head]]);
  const items = reviewQueue({ open, policy, on: "2026-12-21", heads });
  const [item] = items;
  if (item === undefined) throw new Error("the pull request is not in the queue");
  const links = { overview: null, queue: "queue.html", pull: () => "pull-7.html" };
  const media = scene.media ?? { why: "no checkout of this head was named" };
  const decision = scene.decision === undefined ? {} : { decision: scene.decision };
  return {
    view: renderEvidenceView({ open, pull, item, head, policy, media, links, ...decision }),
    queue: renderReviewQueue({ ...open, items, samples: { why: "No sample." }, links }),
  };
}

/** The titles of the page's sections, in order. */
const sections = (page: string) =>
  [...page.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map((match) => match[1]);

const OFFER = "Approve it on GitHub";
const MISSING = "Missing for a judgement on the evidence";

describe("a pull request with valid evidence", () => {
  const media: MediaView = {
    needs: "embedded",
    runs: new Map([
      [
        "P1",
        [
          {
            kind: "video",
            path: artifacts[0]?.path ?? "",
            src: "data:video/webm;base64,AAAA",
            chapters: [{ title: `open ${HOSTILE}`, atMs: 61_000 }],
          },
          {
            kind: "screenshot",
            path: artifacts[1]?.path ?? "",
            src: "data:image/png;base64,BBBB",
            chapters: [],
          },
        ],
      ],
    ]),
  };

  it("shows every criterion with its claim, command, verdict and transcript, and offers a decision", () => {
    const { view } = pagesOf();
    expect(sections(view).slice(0, 3)).toEqual(["Decide", "Goal", "Criteria and proofs"]);
    expect(view).toContain(OFFER);
    for (const [id, criterion] of [
      ["P1", "one"],
      ["P2", "two"],
    ] as const) {
      const part = view.slice(view.indexOf(`<li class="item" id="${id}">`)).split("\n</li>")[0];
      expect(part).toContain(`<span class="state go">passed</span>`);
      expect(part).toContain(`Criterion: ${criterion}`);
      expect(part).toContain(`claim of ${id}`);
      expect(part).toContain(`<pre><code>node prove.mjs ${id}</code></pre>`);
      expect(part).toContain("Exit 0, expected 0");
      expect(part).toContain(`<pre>output of ${id}</pre>`);
    }
  });

  it("shows videos with controls and chapters and screenshots in place, and plays nothing itself", () => {
    const { view } = pagesOf({ media });
    expect(view).toMatch(
      /<video aria-label="[^"]+" controls preload="metadata" src="data:video\/webm;base64,AAAA">/,
    );
    expect(view).toContain("<code>~1:01</code> open &lt;script&gt;");
    expect(view).toMatch(/<img src="data:image\/png;base64,BBBB" alt="P1 end\.png">/);
    expect(view).not.toContain("autoplay");
    expect(view).toContain("media-src data:");
    expect(pagesOf().view).not.toContain("media-src");
  });

  it("says when no criteria were frozen, so that a missing one is not taken for proven", () => {
    const without = pagesOf({ texts: { "criteria.json": '{"criteria":""}' } });
    expect(without.view).toContain("the frozen criteria cannot be read from criteria.json");
    const none = pagesOf({ unfrozen: true });
    expect(none.view).toContain("No criteria were frozen for this ticket");
  });

  it("links the diff and holds none", () => {
    const { view } = pagesOf();
    expect(view).toContain('<a href="https://github.com/acme/widgets/pull/7/files">');
    expect(view).not.toContain("@@");
  });

  it("folds a long transcript to its end", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${String(i)}.`).join("\n");
    const { view } = pagesOf({ texts: { "P2.txt": lines } });
    expect(view).toContain("30 earlier lines of the P2 transcript</summary>");
    expect(view).toContain("<pre>line 0.\nline 1.");
    expect(view).toContain("<pre>line 30.\nline 31.");
  });

  it("puts the forms of a server in place of the link, and admits them in its policy", () => {
    const decision = { markup: html`<form method="post"></form>`, forms: true };
    const { view } = pagesOf({ decision });
    expect(view).toContain('<form method="post"></form>');
    expect(view).not.toContain(OFFER);
    expect(view).toContain("form-action &#39;self&#39;");
    const stale = pagesOf({
      decision,
      runs: [run("P1", { changeHash: "d".repeat(64) }), run("P2")],
    });
    expect(stale.view).not.toContain("<form");
    expect(stale.view).toContain("form-action &#39;none&#39;");
  });
});

describe("what is red or missing", () => {
  it.each<[string, Scene, string]>([
    [
      "a stale proof",
      { runs: [run("P1"), run("P2", { changeHash: "d".repeat(64) })] },
      "P2 is stale: it ran on another change than this head&#39;s",
    ],
    [
      "a red proof",
      { runs: [run("P1", { exitCode: 1 }), run("P2")] },
      "P1 failed: exit 1, expected 0",
    ],
    [
      "output that does not match",
      { runs: [run("P1", { expectOutput: "4 passed" }), run("P2")] },
      "P1 failed: its output does not match the pattern it expects",
    ],
    ["a criterion without a proof", { runs: [run("P1")] }, "P2 has no proof"],
    [
      "no evidence",
      { pull: { evidence: { state: "none" }, ticket: null }, cloned: false },
      "there is no evidence at this head",
    ],
    [
      "a red check",
      { pull: { checks: [{ name: "gate", conclusion: "failure", counts: null }] } },
      "red: gate (failure)",
    ],
    [
      "a path nobody judges on evidence",
      { pull: { files: ["src/migrations/2.sql"] } },
      "needs a look at the diff: src/migrations/2.sql",
    ],
    [
      "a review that asks for changes",
      {
        texts: {
          "review.json": JSON.stringify({
            schema: 1,
            issue: 70,
            reviewer: "omp task",
            changedHash: KEY,
            verdict: "changes-requested",
            findings: [{ severity: "nit", file: "src/a.ts", line: 1, summary: "a name" }],
          }),
        },
      },
      "the independent review asks for changes",
    ],
  ])("stands first and takes the offer away: %s", (_name, scene, missing) => {
    const { view, queue } = pagesOf(scene);
    expect(sections(view)[0]).toBe(MISSING);
    expect(view).toContain(`<li>${missing}`);
    expect(view).not.toContain(OFFER);
    expect(view).not.toContain("Can be judged on its evidence");
    expect(queue).toContain(`<li>${missing}`);
    expect(queue).not.toContain("Can be judged on its evidence");
  });

  it("puts the broken proof before the ones that passed", () => {
    const { view } = pagesOf({ runs: [run("P1"), run("P2", { exitCode: 3 })] });
    expect(view.indexOf('id="P2"')).toBeLessThan(view.indexOf('id="P1"'));
  });

  it("does not take a pattern the matcher refuses for a match", () => {
    const refused: HeadIo = { ...io, match: () => "refused" };
    const texts = {
      "evidence.json": JSON.stringify({
        schema: 1,
        issue: 70,
        runs: [run("P1", { expectOutput: "(a+)+$" })],
      }),
      "P1.txt": "aaaa",
    };
    const entries = Object.keys(texts).map((name) => ({ name, isFile: true }));
    const { problems } = judgeHead({ paths: [], key: KEY }, { issue: 70, texts, entries }, refused);
    expect(problems.map(({ kind }) => kind)).toEqual(["failed"]);
  });
});

describe("text of a pull request stays text", () => {
  const pages = () =>
    pagesOf({
      runs: [run("P1", { claim: HOSTILE, command: HOSTILE, expectOutput: "red" })],
      criteria: [HOSTILE],
      texts: {
        "P1.txt": `${HOSTILE}\n`,
        "summary.md": `## Summary\n\n${HOSTILE}\n\n## Changes\n`,
        "review.json": JSON.stringify({
          schema: 1,
          issue: 70,
          reviewer: HOSTILE,
          changedHash: KEY,
          verdict: "approve",
          findings: [
            { severity: "major", file: HOSTILE, line: 1, summary: HOSTILE, resolution: "fixed" },
          ],
        }),
      },
      pull: {
        title: HOSTILE,
        files: [`infra/${HOSTILE}`],
        checks: [{ name: HOSTILE, conclusion: "success", counts: null }],
      },
    });

  it("makes no element, handler or link of a claim, title, path, check, review or transcript", () => {
    for (const page of Object.values(pages())) {
      const body = page.slice(page.indexOf("<body>"));
      expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
      expect(body).not.toMatch(/<script|<img|<iframe/);
      const links = [...body.matchAll(/ href="([^"]*)"/g)].map((match) => match[1] ?? "");
      expect(links.length).toBeGreaterThan(0);
      expect(
        links.filter(
          (href) =>
            !/^(#main|queue\.html|pull-7\.html|https:\/\/github\.com\/acme\/widgets(\/[\w/]+)?)$/.test(
              href,
            ),
        ),
      ).toEqual([]);
    }
  });

  it("shows terminal codes and direction marks and never sends them", () => {
    for (const page of Object.values(pages())) {
      expect(page).not.toMatch(/[\u001b\u202e]/);
      expect(page).toContain("\\u{202e}");
    }
  });
});
