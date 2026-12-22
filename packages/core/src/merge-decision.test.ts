import { describe, expect, it } from "vitest";
import {
  GATE_GROUPS,
  NEVER_AUTO_MERGE,
  gateGroupName,
  mergeDecision,
  parsePolicy,
} from "./index.ts";
import type { MergeInput, PullCheck, PullState } from "./index.ts";

const HEAD = "a".repeat(40);
const OLD = "b".repeat(40);
const REQUIRED = "test";

const policy = parsePolicy({
  schema: 1,
  board: { repo: "acme/shop" },
  branchPrefix: "agent/",
  wip: { maxInProgress: 1 },
  protectedPaths: ["tools/**"],
  codeOwner: "acme",
  agentPaths: ["src/**"],
  autoMerge: { enabled: true, mode: "poll", method: "squash" },
  level: { confirmed: 3, confirmedBy: "acme", confirmedAt: "2026-12-01" },
});

const check = (name: string, change: Partial<PullCheck> = {}): PullCheck => ({
  name,
  app: 1,
  state: "green",
  required: true,
  head: HEAD,
  ...change,
});
const names = [...GATE_GROUPS.map(gateGroupName), REQUIRED];

const pull: PullState = {
  number: 1,
  title: "Change",
  state: "OPEN",
  draft: false,
  crossRepository: false,
  headRef: "agent/1",
  head: HEAD,
  base: "main",
  author: "agent",
  mergeCommit: null,
  issues: [],
  changedFiles: 1,
  mergeState: "CLEAN",
  changesRequested: 0,
  openThreads: 0,
  checks: names.map((name) => check(name)),
  unread: [],
};

const green: MergeInput = {
  policy,
  automations: { schema: 1, automations: { merge: { enabled: true } } },
  level: { level: 3, why: "confirmed by acme on 2026-12-01", demoted: false },
  pull,
  files: ["src/a.ts"],
  defaultBranch: "main",
  required: {
    branch: "main",
    checks: [{ context: REQUIRED, integrationId: null, source: "ruleset" }],
    unread: [],
  },
  demotionIssue: null,
  on: "2026-12-22",
};

const codes = (input: MergeInput) => {
  const { merge, reasons } = mergeDecision(input);
  return merge ? "merge" : reasons.map(({ code }) => code);
};
const withPull = (change: Partial<PullState>): MergeInput => ({
  ...green,
  pull: { ...pull, ...change },
});
const override = { grantedBy: "acme", grantedAt: "2026-12-10", reason: "Owner." };
const overridden = { ...policy, autoMerge: { ...policy.autoMerge, override } };

describe("merges", () => {
  it("a green change on allowed paths at level 3, and names the level", () => {
    expect(mergeDecision(green)).toEqual({
      merge: true,
      reasons: [{ code: "level", text: "level 3: confirmed by acme on 2026-12-01" }],
    });
  });

  it("below level 3 only by an override of the policy that holds today, and names who gave it", () => {
    const low = { level: 1, why: "confirmed", demoted: false };
    expect(mergeDecision({ ...green, policy: overridden, level: low })).toEqual({
      merge: true,
      reasons: [{ code: "level", text: "autoMerge.override by acme on 2026-12-10" }],
    });
    expect(codes({ ...green, policy: overridden, level: low, on: "2026-12-09" })).toEqual([
      "level",
    ]);
  });
});

describe("refuses", () => {
  const automations = { schema: 1 as const, automations: { merge: { enabled: true } } };
  it.each<[string, MergeInput, string]>([
    ["no automations file", { ...green, automations: null }, "automation"],
    ["the kill switch", { ...green, automations: { ...automations, paused: true } }, "automation"],
    [
      "auto-merge off",
      { ...green, policy: { ...policy, autoMerge: { ...policy.autoMerge, enabled: false } } },
      "auto-merge-off",
    ],
    ["an open demotion issue", { ...green, demotionIssue: 7 }, "switched-off"],
    ["an unread demotion issue", { ...green, demotionIssue: "unread" }, "switched-off"],
    ["level 2", { ...green, level: { level: 2, why: "x", demoted: false } }, "level"],
    ["no level", { ...green, level: { level: null, why: "x", demoted: false } }, "level"],
    ["an unread level", { ...green, level: { unread: "no snapshot" } }, "level"],
    [
      "a demotion, whatever an override says",
      { ...green, policy: overridden, level: { level: 4, why: "override", demoted: true } },
      "demoted",
    ],
    ["a closed pull request", withPull({ state: "CLOSED" }), "state"],
    ["a draft", withPull({ draft: true }), "state"],
    ["a fork", withPull({ crossRepository: true }), "state"],
    ["another base", withPull({ base: "release" }), "base"],
    ["a revert of the factory", withPull({ headRef: "aletha/revert-1234567" }), "factory-revert"],
    ["files GitHub did not list", { ...green, files: null }, "files-unread"],
    ["a path outside agentPaths", { ...green, files: ["docs/a.md"] }, "outside-agent-paths"],
    ["a protected path in another case", { ...green, files: ["Tools/a.ts"] }, "protected-path"],
    ["unread required checks", { ...green, required: undefined }, "checks-unread"],
    ["checks GitHub cut off", withPull({ unread: ["checks"] }), "checks-unread"],
    ["a request for changes", withPull({ changesRequested: 1 }), "changes-requested"],
    ["an open review thread", withPull({ openThreads: 1 }), "open-thread"],
    ["reviews GitHub cut off", withPull({ unread: ["review threads"] }), "reviews-unread"],
  ])("%s, and names it", (_name, input, code) => {
    const found = codes(input);
    if (code === "protected-path") expect(found).toContain(code);
    else expect(found).toEqual([code]);
  });

  it("a policy without agentPaths: it allows nothing", () => {
    const open = Object.fromEntries(
      Object.entries(policy).filter(([key]) => key !== "agentPaths"),
    ) as MergeInput["policy"];
    expect(codes({ ...green, policy: open })).toEqual(["outside-agent-paths"]);
  });

  it("with every reason, not the first", () => {
    const input = { ...withPull({ draft: true, openThreads: 2 }), files: ["docs/a.md"] };
    expect(codes(input)).toEqual(["state", "outside-agent-paths", "open-thread"]);
  });

  it("required checks of another branch, or with a source nobody could read", () => {
    const required = { branch: "main", checks: [], unread: ["ruleset" as const] };
    expect(codes({ ...green, required })).toEqual(["checks-unread"]);
    expect(codes({ ...green, required: { ...required, branch: "dev", unread: [] } })).toEqual([
      "checks-unread",
    ]);
  });

  it("a file name with a line break on one line", () => {
    const { reasons } = mergeDecision({ ...green, files: ["docs/a\n::error::b"] });
    expect(reasons[0]?.text).toBe("outside agentPaths: docs/a\\u{a}::error::b");
  });
});

describe("never automatic", () => {
  const everything = { ...policy, protectedPaths: ["none"], agentPaths: ["**"] };
  const at4 = { ...green, policy: everything, level: { level: 4, why: "x", demoted: false } };

  it.each([
    [".github/workflows/ci.yml", "CI configuration"],
    ["apps/web/.gitlab-ci.yml", "CI configuration"],
    ["services/api/Dockerfile", "infrastructure"],
    ["docker-compose.prod.yml", "infrastructure"],
    ["ops/main.tf", "infrastructure"],
    ["charts/shop/Chart.yaml", "infrastructure"],
    ["deploy/K8S/service.yaml", "infrastructure"],
    ["db/migrations/0001_init.sql", "migrations"],
    ["server/Alembic/env.py", "migrations"],
    ["src/main/resources/db/V2__add_user.sql", "migrations"],
    ["src/Auth/session.ts", "auth"],
    ["src/middleware/authGuard.ts", "auth"],
    ["src/oauth-callback.ts", "auth"],
    ["scripts/deploy.sh", "deploy"],
    ["fly.toml", "deploy"],
    ["bin/deploy", "deploy"],
    ["src/bin/migrate", "migrations"],
    ["src/auth", "auth"],
    ["infra", "infrastructure"],
    ["ops/k8s", "infrastructure"],
    ["ci/azure-pipelines/build.yml", "CI configuration"],
    [".azure-pipelines/build.yml", "CI configuration"],
    ["ci/build.sh", "CI configuration"],
    ["src/authenticate.ts", "auth"],
    ["src/authorize.ts", "auth"],
    ["src/requireAuth.ts", "auth"],
    ["src/middleware/withAuth.test.ts", "auth"],
    ["src/AuthContext.tsx", "auth"],
    ["src/authservice.py", "auth"],
    ["src/OAuth2Client.java", "auth"],
    ["src/permission.ts", "auth"],
    ["src/user_session.rb", "auth"],
    ["src/sessions/store.ts", "auth"],
    ["src/passwordReset.ts", "auth"],
    ["src/SignInForm.tsx", "auth"],
    ["src/sign-up/page.tsx", "auth"],
    ["src/LogInForm.tsx", "auth"],
    ["db/migrate.ts", "migrations"],
    ["src/db/migrations.ts", "migrations"],
    ["src/migrations.py", "migrations"],
    ["src/runMigration.ts", "migrations"],
    ["src/PaymentService.ts", "payments"],
    ["src/billing/plan.ts", "payments"],
    ["src/readSecret.ts", "secrets"],
    ["src/cryptoBox.ts", "secrets"],
    ["config/.env.production", "secrets"],
    ["src/k8sClient.ts", "infrastructure"],
    [".aletha/automations.json", "rules"],
    [".github/CODEOWNERS", "rules"],
  ])("%s at level 4 with a policy that allows it (%s)", (file, kind) => {
    const { merge, reasons } = mergeDecision({ ...at4, files: ["src/a.ts", file] });
    expect(merge).toBe(false);
    expect(reasons.map(({ text }) => text)).toContain(`never automatic (${kind}): ${file}`);
  });

  it("a file renamed out of such a folder: its earlier name counts", () => {
    expect(codes({ ...at4, files: ["src/session.ts", "src/auth/session.ts"] })).toEqual([
      "never-automatic",
    ]);
  });

  it("but not names that only look alike", () => {
    const files = [
      ...["src/authors/list.ts", "src/author.ts", "src/authoring/a.ts", "src/coAuthor.ts"],
      ...["src/authority.ts", "src/deployed-at.ts", "src/charts/a.ts", "src/obsession.ts"],
      ...["src/immigrant.ts", "src/secretary.ts", "src/tokenizer.ts", "src/environment.ts"],
      ...["src/logInfo.ts", "src/designInput.ts", "src/log/in.ts"],
    ];
    expect(codes({ ...at4, files })).toBe("merge");
  });

  it("each kind has names", () => {
    for (const { globs, words } of Object.values(NEVER_AUTO_MERGE)) {
      expect(globs.length > 0 || words !== null).toBe(true);
    }
  });
});

describe("checks at this head", () => {
  const checksWith = (change: readonly PullCheck[]) => {
    const changed = new Set(change.map(({ name }) => name));
    const kept = pull.checks.filter(({ name }) => !changed.has(name));
    const { reasons } = mergeDecision(withPull({ checks: [...kept, ...change] }));
    return reasons.map(({ text }) => text);
  };

  it.each(names)("%s: not a success, missing, running or of an older head is not green", (name) => {
    expect(checksWith([check(name, { state: "not green" })])).toEqual([
      `the check ${name} is not a success`,
    ]);
    expect(checksWith([check(name, { state: "running" })])).toEqual([
      `the check ${name} is still running`,
    ]);
    expect(checksWith([check(name, { head: OLD })])).toEqual([
      `the check ${name} judged another commit`,
    ]);
    const without = pull.checks.filter((candidate) => candidate.name !== name);
    expect(mergeDecision(withPull({ checks: without })).reasons).toEqual([
      { code: "check", text: `the check ${name} is missing` },
    ]);
  });

  it("two reports of one name have to be green both", () => {
    expect(checksWith([check(REQUIRED), check(REQUIRED, { state: "not green" })])).toEqual([
      `the check ${REQUIRED} is not a success`,
    ]);
  });

  it("a check another App reported is not the one the ruleset requires", () => {
    const required = {
      branch: "main",
      checks: [{ context: REQUIRED, integrationId: 42, source: "ruleset" as const }],
      unread: [],
    };
    expect(mergeDecision({ ...green, required }).reasons).toEqual([
      { code: "check", text: `the check ${REQUIRED} is missing` },
    ]);
  });
});
