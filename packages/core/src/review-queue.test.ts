import { describe, expect, it } from "vitest";
import type { HeadJudgement, HeadProblem } from "./cockpit-head.ts";
import type { OpenPull, OpenSnapshot } from "./cockpit-snapshot.ts";
import type { EvidenceRun } from "./evidence.ts";
import { parsePolicy } from "./policy.ts";
import type { Policy } from "./policy.ts";
import { onEvidenceAlone, reviewQueue } from "./review-queue.ts";

const ON = "2026-12-21";
const HEAD = "a".repeat(40);
const OLDER = "b".repeat(40);
const KEY = "c".repeat(64);

/** Green pull requests on `src/` merge by themselves; a migration never does. */
const policy = (changes: object = {}): Policy =>
  parsePolicy({
    schema: 1,
    board: { repo: "acme/widgets" },
    branchPrefix: "agent/",
    wip: { maxInProgress: 3 },
    codeOwner: "acme-owner",
    protectedPaths: ["tools/**", "**/migrations/**"],
    agentPaths: ["src/**", "docs/**"],
    autoMerge: {
      enabled: true,
      mode: "native",
      method: "squash",
      override: { grantedBy: "acme-owner", grantedAt: "2026-11-01", reason: "fixture" },
    },
    ...changes,
  });

const green = (name: string) => ({ name, conclusion: "success" as const, counts: null });

/** Every check the base expects, green. */
const GREEN = ["gate", "aletha/guardrails", "aletha/evidence", "aletha/feature-map"].map(green);

/** A green pull request of a member's ticket with current evidence: nothing makes it wait. */
const pull = (changes: Partial<OpenPull> = {}): OpenPull => ({
  number: 7,
  title: "A change",
  headSha: HEAD,
  headBranch: "agent/70-change",
  base: "main",
  draft: false,
  createdAt: "2026-12-18T23:00:00Z",
  author: "bot",
  files: ["src/a.ts"],
  renamed: [],
  checks: GREEN,
  reviews: [],
  unresolvedThreads: 0,
  autoMerge: true,
  evidencePage: null,
  ticket: { number: 70, author: "member" },
  evidence: {
    state: "valid",
    proofs: [{ id: "P1", exitCode: 0, expectExit: 0, changeHash: KEY, media: 2 }],
  },
  ...changes,
});

const run: EvidenceRun = {
  id: "P1",
  claim: "it works",
  command: "true",
  expectExit: 0,
  exitCode: 0,
  transcript: ".aletha/evidence/70/P1.txt",
  sourceHash: KEY,
  changeHash: KEY,
};

/** The clone's judgement of a head whose one proof passed, with `problems`. */
const head = (
  problems: readonly HeadProblem[] = [],
  paths: readonly string[] = ["src/a.ts"],
): HeadJudgement => ({
  paths,
  proofs: [
    {
      run,
      transcript: "ok",
      failure: problems.some(({ kind }) => kind === "failed") ? "exit 1, expected 0" : null,
      stale: problems.some(({ kind }) => kind === "stale"),
    },
  ],
  criteria: [],
  criteriaChanges: [],
  goal: null,
  review: null,
  problems,
});

const open = (...pulls: OpenPull[]): OpenSnapshot => ({
  schema: 1,
  repo: "acme/widgets",
  url: "https://github.com/acme/widgets",
  defaultBranch: "main",
  fetchedAt: `${ON}T08:00:00Z`,
  required: [{ base: "main", known: true, checks: ["gate"] }],
  pulls,
});

const PROTECTED = { files: ["tools/x.mjs"] };

/** The one item of a queue with `one`, judged with `clone`; undefined when it does not wait. */
function itemOf(one: Partial<OpenPull>, clone: HeadJudgement | null = head(), under = policy()) {
  const heads = new Map(clone === null ? [] : [[7, clone]]);
  return reviewQueue({ open: open(pull(one)), policy: under, on: ON, heads })[0];
}

const review = (state: OpenPull["reviews"][number]["state"], commit: string) => ({ state, commit });

describe("which pull requests wait, and why", () => {
  it("leaves out a green one that merges by itself", () => {
    expect(itemOf({})).toBeUndefined();
  });

  it.each<[string, Partial<OpenPull>, string, string]>([
    ["a protected path", PROTECTED, "protected-path", "protected: tools/x.mjs"],
    [
      "a path that never merges by itself, which the policy does not name",
      { files: ["src/billing/invoice.ts"] },
      "never-automatic",
      "never merges by itself (payments): src/billing/invoice.ts",
    ],
    [
      "a path outside agentPaths",
      { files: ["infra/a.tf", "infra/b.tf", "infra/c.tf", "infra/d.tf"] },
      "outside-agent-paths",
      "outside agentPaths: infra/a.tf, infra/b.tf and 2 more",
    ],
    [
      "a stranger's ticket",
      { ticket: { number: 70, author: "stranger" } },
      "stranger-ticket",
      "ticket #70 was written by someone without write access",
    ],
    [
      "a ticket of an unknown author",
      { ticket: { number: 70, author: "unknown" } },
      "stranger-ticket",
      "ticket #70 was written by an unknown account",
    ],
    [
      "a requested change with a new head",
      { reviews: [review("CHANGES_REQUESTED", OLDER)] },
      "change-answered",
      "a requested change was answered by a new head",
    ],
    [
      "a requested change at this head",
      { reviews: [review("CHANGES_REQUESTED", HEAD)] },
      "change-requested",
      "a change is requested at this head",
    ],
  ])("puts %s into the queue", (_name, change, kind, text) => {
    expect(itemOf(change)?.reasons).toEqual([{ kind, text }]);
  });

  it("waits while the policy switches auto-merge on by a level that is not in force yet", () => {
    const later = policy({
      autoMerge: { enabled: true, mode: "native", method: "squash" },
      level: { confirmed: 3, confirmedBy: "acme-owner", confirmedAt: "2026-12-22" },
    });
    expect(itemOf({}, head(), later)?.reasons.map(({ kind }) => kind)).toEqual(["level"]);
  });

  it("names the level while nothing merges by itself, by the day's confirmation and override", () => {
    const off = { enabled: false, mode: "native", method: "squash" };
    const reason = (changes: object) =>
      itemOf({}, head(), policy({ autoMerge: off, ...changes }))?.reasons[0]?.text;
    const level = (confirmed: number, confirmedAt: string) => ({
      level: { confirmed, confirmedBy: "acme-owner", confirmedAt },
    });
    const override = {
      rule: "level:3",
      grantedBy: "acme-owner",
      grantedAt: "2026-12-15",
      until: "2026-12-20",
      reason: "fixture",
      see: "docs",
    };
    expect(reason({})).toBe("no level is confirmed; only level 3 merges by itself");
    expect(reason(level(2, ON))).toBe("level 2 is in the policy; only level 3 merges by itself");
    expect(reason(level(3, "2026-12-22"))).toMatch(/^no level is confirmed/);
    expect(reason({ overrides: [override] })).toMatch(/^no level is confirmed/);
    expect(reason({ overrides: [{ ...override, until: ON }] })).toBe(
      "auto-merge is switched off in the policy",
    );
  });

  it("finds a protected file behind a rename only the clone knows, and says when nobody does", () => {
    const renamed = { files: ["src/new.ts"], renamed: ["src/new.ts"] };
    expect(itemOf(renamed, head([], ["src/new.ts", "tools/old.ts"]))?.reasons[0]?.text).toBe(
      "protected: tools/old.ts",
    );
    expect(itemOf(renamed, null)?.reasons[0]?.text).toBe(
      "renamed, from a path this clone does not know: src/new.ts",
    );
    expect(itemOf(renamed)).toBeUndefined();
  });

  it("leaves out a draft", () => {
    expect(itemOf({ ...PROTECTED, draft: true })).toBeUndefined();
  });

  it("counts an approval for the head it was given for and no other", () => {
    expect(itemOf({ ...PROTECTED, reviews: [review("APPROVED", HEAD)] })).toBeUndefined();
    expect(itemOf({ ...PROTECTED, reviews: [review("APPROVED", OLDER)] })).toBeDefined();
    expect(itemOf({ ...PROTECTED, reviews: [{ state: "APPROVED", commit: null }] })).toBeDefined();
  });

  it("keeps a requested change open until its reviewer takes it back, whoever approves", () => {
    const reviews = [review("APPROVED", HEAD), review("CHANGES_REQUESTED", OLDER)];
    expect(itemOf({ ...PROTECTED, reviews })?.reasons.map(({ kind }) => kind)).toEqual([
      "change-answered",
    ]);
  });
});

describe("whether the evidence is enough", () => {
  const waits = { files: ["notes.md"] };

  it("is, with current evidence, green checks and no path that rules it out", () => {
    const item = itemOf(waits);
    expect(item).toMatchObject({
      evidence: { state: "current", criteria: 1, passed: 1, media: 2 },
      missing: [],
      waitsFor: "reviewer",
      ageDays: 3,
      url: "https://github.com/acme/widgets/pull/7",
    });
    expect(item !== undefined && onEvidenceAlone(item)).toBe(true);
  });

  it.each<[string, Partial<OpenPull>, HeadJudgement | null, string, string]>([
    ["none", { evidence: { state: "none" } }, null, "none", "there is no evidence at this head"],
    [
      "an invalid bundle",
      { evidence: { state: "invalid", problem: "runs.0.id: must look like P1" } },
      null,
      "invalid",
      "the evidence is invalid: runs.0.id: must look like P1",
    ],
    ["a stale proof", {}, head([{ kind: "stale", text: "P1 is stale" }]), "stale", "P1 is stale"],
    [
      "a red proof",
      {},
      head([{ kind: "failed", text: "P1 failed: exit 1, expected 0" }]),
      "failed",
      "P1 failed: exit 1, expected 0",
    ],
    [
      "a criterion without a proof",
      {},
      head([{ kind: "incomplete", text: "P2 has no proof" }]),
      "incomplete",
      "P2 has no proof",
    ],
    [
      "a review of another change",
      {},
      head([{ kind: "review", text: "the independent review read another change" }]),
      "current",
      "the independent review read another change",
    ],
    [
      "a head the clone lacks",
      {},
      null,
      "unchecked",
      "this clone lacks the head, so its evidence was not compared: git fetch origin main pull/7/head",
    ],
    [
      "fewer proofs in the clone than on GitHub",
      {},
      { ...head(), proofs: [] },
      "invalid",
      "this clone does not hold the evidence GitHub shows at this head",
    ],
  ])("is not with %s, which it names", (_name, change, clone, state, missing) => {
    const item = itemOf({ ...waits, ...change }, clone);
    expect(item?.evidence.state).toBe(state);
    expect(item?.missing).toEqual([missing]);
  });

  it.each<[string, OpenPull["checks"], string[]]>([
    [
      "a red one, with its counts",
      [
        ...GREEN,
        { name: "units", conclusion: "failure", counts: { passed: 3, total: 4 } },
        { name: "slow", conclusion: "timed_out", counts: null },
      ],
      ["red: units (1 of 4 failed), slow (timed out)"],
    ],
    [
      "one that runs",
      [...GREEN, { name: "build", conclusion: null, counts: null }],
      ["not finished: build"],
    ],
    [
      "a neutral one",
      [...GREEN, { name: "audit", conclusion: "neutral", counts: null }],
      ["judged nothing: audit"],
    ],
    [
      "a skipped aletha group",
      [
        ...GREEN.filter(({ name }) => name !== "aletha/evidence"),
        { name: "aletha/evidence", conclusion: "skipped", counts: null },
      ],
      ["judged nothing: aletha/evidence"],
    ],
    [
      "a skipped job of the repository's own, which is no gap",
      [...GREEN, { name: "deploy", conclusion: "skipped", counts: null }],
      [],
    ],
    [
      "a green one nobody expects instead of the expected ones",
      [green("Vercel")],
      ["expected and did not run: aletha/guardrails, aletha/evidence and 2 more"],
    ],
    [
      "a required one that is missing",
      GREEN.filter(({ name }) => name !== "gate"),
      ["expected and did not run: gate"],
    ],
  ])("reads the checks: %s", (_name, checks, missing) => {
    expect(itemOf({ ...waits, checks })?.missing).toEqual(missing);
  });

  it("names a group without a row, whatever it reports, and leaves its repair to the repository", () => {
    const one = (checks: OpenPull["checks"]) =>
      reviewQueue({
        open: open(pull({ ...waits, checks })),
        policy: policy(),
        on: ON,
        heads: new Map([[7, head()]]),
        emptyGroups: ["evidence"],
      })[0];
    const others = GREEN.filter(({ name }) => name !== "aletha/evidence");
    const why =
      'no row of .aletha/gate.json on the default branch is in the group evidence; add the row `{ "id": "evidence", "use": "aletha/evidence", "group": "evidence" }`';
    for (const conclusion of ["neutral", "failure"] as const) {
      const item = one([...others, { name: "aletha/evidence", conclusion, counts: null }]);
      expect(item?.missing).toEqual([`aletha/evidence judged nothing: ${why}`]);
      expect(item?.waitsFor).toBe("reviewer");
    }
    expect(one(others)?.missing).toEqual([`aletha/evidence did not run: ${why}`]);
  });

  it("does not guess what a base requires that GitHub did not show", () => {
    const elsewhere = itemOf({ ...waits, base: "release" });
    expect(elsewhere?.missing).toEqual([
      "GitHub did not show every check release requires, so one may be missing here: fetch with a token that may read the branch's rules",
    ]);
  });

  it("waits for its author on a red check the base expects, not on any other", () => {
    const red = (name: string) => ({ name, conclusion: "failure" as const, counts: null });
    const rest = GREEN.filter(({ name }) => name !== "gate");
    expect(itemOf({ ...waits, checks: [...rest, red("gate")] })?.waitsFor).toBe("author");
    expect(itemOf({ ...waits, checks: [...GREEN, red("needs-owner")] })?.waitsFor).toBe("reviewer");
  });

  it("says why the clone could not compare a head", () => {
    const heads = new Map([[7, "it shares no history with main"]]);
    const [item] = reviewQueue({ open: open(pull(waits)), policy: policy(), on: ON, heads });
    expect(item?.missing).toEqual([
      "the evidence was not compared with the head: it shares no history with main",
    ]);
  });

  it("is never for a path that never merges by itself, whatever the policy protects", () => {
    expect(itemOf({ files: ["src/billing/invoice.ts"] })?.missing).toEqual([
      "needs a look at the diff: src/billing/invoice.ts",
    ]);
  });

  it("is never for a migration, however green", () => {
    expect(itemOf({ files: ["src/db/Migrations/2.sql"] })?.missing).toEqual([
      "needs a look at the diff: src/db/Migrations/2.sql",
    ]);
  });
});

describe("the order", () => {
  const at = (number: number, day: string, change: Partial<OpenPull> = {}) =>
    pull({
      number,
      headBranch: `agent/${String(number)}-x`,
      createdAt: `2026-12-${day}T00:00:00Z`,
      files: ["notes.md"],
      ...change,
    });
  const red = { checks: [{ name: "gate", conclusion: "failure" as const, counts: null }] };
  const pulls = [
    at(1, "01", red),
    at(2, "05"),
    at(3, "03"),
    at(4, "19", { headBranch: "revert-9-login", ...red }),
    at(5, "18", { headBranch: "agent/5-base" }),
    at(6, "19", { base: "agent/5-base" }),
    at(7, "03"),
    at(8, "19", { base: "agent/2-x", draft: true }),
  ];

  it("puts what holds up the main line first, then ready ones by age, then the authors'", () => {
    const heads = new Map(pulls.map(({ number }) => [number, head()]));
    const queue = (all: OpenPull[]) =>
      reviewQueue({ open: open(...all), policy: policy(), on: ON, heads });
    const items = queue(pulls);
    expect(items.map(({ number }) => number)).toEqual([5, 4, 3, 7, 2, 6, 1]);
    expect(items.map(({ blocks }) => blocks).slice(0, 3)).toEqual([
      "#6 waits for it",
      "takes a change on main back",
      null,
    ]);
    expect(queue([...pulls].reverse())).toEqual(items);
  });
});
