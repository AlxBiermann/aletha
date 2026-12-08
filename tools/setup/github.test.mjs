import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../lib/sh.mjs";
import { SETTINGS_FILE, parseRepoSettings, readExpected } from "./expected.mjs";
import { rulesetBody, setup } from "./github.mjs";

const REPO = "AlxBiermann/aletha";
const RULESET_ID = 27491537;
const SETTINGS = JSON.parse(readFileSync(join(ROOT, SETTINGS_FILE), "utf8"));
// The live state once #129 is applied: its rules (with the expected bypass actor and settings
// below) are in sync. The rules captured before the apply are the starting point of "before the
// apply".
const LIVE_RULES = JSON.parse(
  readFileSync(join(ROOT, "tools", "fixtures", "ruleset-live-main-codeowners.json"), "utf8"),
);
const BEFORE_APPLY_RULES = JSON.parse(
  readFileSync(join(ROOT, "tools", "fixtures", "ruleset-live-main.json"), "utf8"),
);
const EXPECTED = readExpected(ROOT);
const ADMIN = { admin: true, maintain: true, push: true, triage: true, pull: true };
const EXTRA_ACTOR = { actor_id: 5830059, actor_type: "Integration", bypass_mode: "always" };
// The admin role with a pull-request-only bypass, the entry of the expected file (#129, D4).
const ADMIN_ROLE = { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "pull_request" };

function mainRuleset(rules = LIVE_RULES, bypass = [ADMIN_ROLE]) {
  return {
    id: RULESET_ID,
    name: "main",
    target: "branch",
    enforcement: "active",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: rules.map(({ type, parameters }) => (parameters ? { type, parameters } : { type })),
    bypass_actors: bypass,
  };
}

const POLICY_ID = 24212;

// The Actions policy as GitHub answers it once the owner created it by hand (#660): its own fields,
// and the workflow path condition with `exclude` before `include`.
function livePolicy(change = {}) {
  return {
    id: POLICY_ID,
    name: "protected-paths judge",
    target: "actions",
    source_type: "Repository",
    source: REPO,
    enforcement: "active",
    conditions: {
      workflow_path: { exclude: [], include: [".github/workflows/protected-paths.yml"] },
    },
    rules: [
      { type: "restrict_action_events", parameters: { allowed_events: ["pull_request_target"] } },
    ],
    node_id: "MDE0OkFjdGlvbnNSdWxlc2V0MjQyMTI=",
    ...change,
  };
}

function reply(json) {
  return { code: 0, stdout: json === undefined ? "" : JSON.stringify(json), out: "" };
}

const failure = { code: 1, stdout: "", out: "gh: Server Error (HTTP 500)" };
const notFound = { code: 1, stdout: "", out: "gh: Not Found (HTTP 404)" };

/**
 * A stand-in for `gh api` over a repository held in memory: reads answer from the state, writes
 * change it as GitHub would. `pages: null` is a repository with Pages off (reads answer 404),
 * `hideBypass` drops `bypass_actors` from ruleset reads (an App token), `failOn` fails one call
 * ("PUT repos/…"), `notJson` answers one call with HTML, `answer` maps a call to a JSON answer,
 * `ignoreWrites` accepts writes without changing anything, `failReadAfterWrite` fails every read
 * once something was written, `policies` holds the repository's Actions policies, and `fork`
 * changes its fork pull request approval.
 */
function fakeGitHub(options = {}) {
  const state = {
    repository: { ...SETTINGS.repository, permissions: ADMIN, ...options.repository },
    actions: { ...SETTINGS.actions, ...options.actions },
    fork: { ...SETTINGS.fork_pr_approval, ...options.fork },
    pages: Object.hasOwn(options, "pages") ? options.pages : { ...SETTINGS.pages },
    rulesets: options.rulesets ?? [mainRuleset()],
    policies: options.policies ?? [livePolicy()],
  };
  const calls = [];
  const branchRules = () =>
    state.rulesets
      .filter((ruleset) => ruleset.enforcement === "active")
      .flatMap((ruleset) => ruleset.rules.map((rule) => ({ ...rule, ruleset_id: ruleset.id })));
  const rulesetRead = (id) => {
    const found = state.rulesets.find((ruleset) => ruleset.id === id);
    if (!options.hideBypass) return found;
    const rest = { ...found };
    delete rest.bypass_actors;
    return rest;
  };
  const writePolicy = (method, endpoint, body) => {
    if (method === "POST") state.policies.push({ id: 1, ...body });
    else {
      const id = Number(endpoint.split("/").pop());
      state.policies = state.policies.map((policy) =>
        policy.id === id ? { ...policy, ...body } : policy,
      );
    }
    return reply({});
  };
  const write = (method, endpoint, body) => {
    if (options.ignoreWrites) return reply();
    if (endpoint.includes("/actions/policies")) return writePolicy(method, endpoint, body);
    if (method === "PATCH") Object.assign(state.repository, body);
    else if (endpoint.endsWith("/actions/permissions/workflow")) state.actions = body;
    else if (endpoint.endsWith("/fork-pr-contributor-approval")) state.fork = body;
    else if (endpoint.endsWith("/pages")) state.pages = { ...state.pages, ...body };
    else if (method === "POST") state.rulesets.push({ id: 1, ...body });
    else {
      const id = Number(endpoint.split("/").pop());
      state.rulesets = state.rulesets.map((ruleset) =>
        ruleset.id === id ? { id, ...body } : ruleset,
      );
    }
    if (endpoint.endsWith("/pages")) return reply(method === "POST" ? state.pages : undefined);
    return reply(method === "PUT" && endpoint.includes("actions") ? undefined : {});
  };
  const read = (endpoint) => {
    if (endpoint.endsWith("/actions/policies")) {
      const policies = state.policies.map(({ id, name, enforcement }) => ({
        id,
        name,
        enforcement,
      }));
      return reply({ total_count: policies.length, policies });
    }
    if (endpoint.includes("/actions/policies/")) {
      const id = Number(endpoint.split("/").pop());
      return reply(state.policies.find((policy) => policy.id === id));
    }
    if (endpoint === `repos/${REPO}`) return reply(state.repository);
    if (endpoint.endsWith("/actions/permissions/workflow")) return reply(state.actions);
    if (endpoint.endsWith("/fork-pr-contributor-approval")) return reply(state.fork);
    if (endpoint.endsWith("/pages")) return state.pages === null ? notFound : reply(state.pages);
    if (endpoint.endsWith("/rules/branches/main")) return reply(branchRules());
    if (endpoint.endsWith("/rulesets")) {
      return reply(
        state.rulesets.map(({ id, name, target, enforcement }) => ({
          id,
          name,
          target,
          enforcement,
        })),
      );
    }
    return reply(rulesetRead(Number(endpoint.split("/").pop())));
  };
  const gh = (args, input) => {
    const method = args[args.indexOf("-X") + 1];
    const endpoint = args[args.indexOf("-X") + 2].split("?")[0];
    const body = input === undefined ? undefined : JSON.parse(input);
    calls.push({ method, endpoint, body });
    const call = `${method} ${endpoint}`;
    const written = calls.some((item) => item.method !== "GET");
    if (options.failOn === call || (options.failReadAfterWrite && method === "GET" && written)) {
      return failure;
    }
    if (options.notJson === call) return { code: 0, stdout: "<html>", out: "" };
    if (options.answer && Object.hasOwn(options.answer, call)) return reply(options.answer[call]);
    return method === "GET" ? read(endpoint) : write(method, endpoint, body);
  };
  return { gh, calls, state, writes: () => calls.filter((call) => call.method !== "GET") };
}

function runSetup(fake, args = [], env = {}) {
  return setup({ args, gh: fake.gh, env, root: ROOT });
}

/** A temporary tree with this repo's ruleset file and policy and the given settings file. */
function treeWith(settings) {
  const root = mkdtempSync(join(tmpdir(), "setup-github-"));
  for (const file of [".github/ruleset-main.json", ".aletha/policy.json"]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    cpSync(join(ROOT, file), join(root, file));
  }
  writeFileSync(join(root, SETTINGS_FILE), JSON.stringify(settings));
  return root;
}

function withRule(type, parameters) {
  const ruleset = mainRuleset();
  ruleset.rules = ruleset.rules.map((rule) =>
    rule.type === type ? { ...rule, parameters: { ...rule.parameters, ...parameters } } : rule,
  );
  return ruleset;
}

describe("parseRepoSettings", () => {
  it("accepts the committed file", () => {
    expect(parseRepoSettings(structuredClone(SETTINGS))).toEqual(SETTINGS);
  });

  it.each([
    [
      { repository: { allow_auto_merge: "yes" } },
      /"repository\.allow_auto_merge" must be a boolean, got string/,
    ],
    [{ repository: { colour: "red" } }, /"repository\.colour" is not a known key/],
    [
      { actions: { default_workflow_permissions: "admin" } },
      /"actions\.default_workflow_permissions" must be one of "read", "write"/,
    ],
    [{ extra: {} }, /"extra" is not a known key/],
    [{ schema: 2 }, /"schema" must be one of 1, got 2/],
    [{ pages: { build_type: "legacy" } }, /"pages\.build_type" must be one of "workflow"/],
    [
      { fork_pr_approval: { approval_policy: "everyone" } },
      /"fork_pr_approval\.approval_policy" must be one of "first_time_contributors_new_to_github", "first_time_contributors", "all_external_contributors", got "everyone"/,
    ],
  ])("rejects %j naming the key", (change, message) => {
    const json = structuredClone(SETTINGS);
    for (const [key, value] of Object.entries(change)) {
      json[key] = typeof value === "object" && key in json ? { ...json[key], ...value } : value;
    }
    expect(() => parseRepoSettings(json)).toThrow(message);
  });

  it("rejects a missing key", () => {
    const json = structuredClone(SETTINGS);
    delete json.actions.can_approve_pull_request_reviews;
    expect(() => parseRepoSettings(json)).toThrow(
      /"actions\.can_approve_pull_request_reviews" is missing/,
    );
  });

  it("rejects a missing fork_pr_approval section", () => {
    const json = structuredClone(SETTINGS);
    delete json.fork_pr_approval;
    expect(() => parseRepoSettings(json)).toThrow(/"fork_pr_approval" is missing/);
  });
});

describe("diff", () => {
  it("is in sync on today's live state and writes nothing", () => {
    const fake = fakeGitHub();
    expect(runSetup(fake)).toEqual({ code: 0, lines: ["setup: in sync"] });
    expect(fake.writes()).toEqual([]);
  });

  it.each([
    [
      { repository: { allow_auto_merge: false } },
      "repository.allow_auto_merge: live false, expected true",
    ],
    [
      { actions: { can_approve_pull_request_reviews: false } },
      "actions.can_approve_pull_request_reviews: live false, expected true",
    ],
    [
      { rulesets: [withRule("pull_request", { require_code_owner_review: false })] },
      "ruleset: pull_request.require_code_owner_review: expected true, got false",
    ],
  ])("names one changed setting %j", (options, line) => {
    const fake = fakeGitHub(options);
    expect(runSetup(fake)).toEqual({ code: 1, lines: [line, "setup: 1 difference(s)"] });
    expect(fake.writes()).toEqual([]);
  });

  it("reports extra live rules and checks as notes, not differences", () => {
    const ruleset = withRule("required_status_checks", {
      required_status_checks: [
        ...LIVE_RULES[4].parameters.required_status_checks,
        { context: "audit" },
      ],
    });
    ruleset.rules.push({ type: "creation" });
    expect(runSetup(fakeGitHub({ rulesets: [ruleset] }))).toEqual({
      code: 0,
      lines: [
        "note: ruleset: extra live rule creation (kept)",
        'note: ruleset: extra required check "audit" (kept)',
        "setup: in sync",
      ],
    });
  });

  it("counts hidden bypass actors and an extra actor as differences", () => {
    expect(runSetup(fakeGitHub({ hideBypass: true })).lines).toEqual([
      `ruleset: ruleset ${RULESET_ID} shows no bypass_actors; only a token with write access to the ruleset sees them`,
      "setup: 1 difference(s)",
    ]);
    const ruleset = { ...mainRuleset(), bypass_actors: [EXTRA_ACTOR] };
    expect(runSetup(fakeGitHub({ rulesets: [ruleset] })).lines[0]).toMatch(
      /^ruleset: bypass_actors: .*Integration.* not expected$/,
    );
  });

  it.each([
    [
      { failOn: `GET repos/${REPO}/actions/permissions/workflow` },
      `setup: GET repos/${REPO}/actions/permissions/workflow failed: gh: Server Error (HTTP 500)`,
    ],
    [
      { notJson: `GET repos/${REPO}/rulesets` },
      `setup: GET repos/${REPO}/rulesets did not answer JSON`,
    ],
    [
      { repository: { allow_auto_merge: undefined } },
      `setup: GET repos/${REPO} has no field allow_auto_merge`,
    ],
    [
      { answer: { [`GET repos/${REPO}/rules/branches/main`]: { message: "x" } } },
      `setup: GET repos/${REPO}/rules/branches/main did not answer a list`,
    ],
    [
      { answer: { [`GET repos/${REPO}/rulesets/${RULESET_ID}`]: { id: RULESET_ID, rules: [] } } },
      `setup: GET repos/${REPO}/rulesets/${RULESET_ID} has no field conditions`,
    ],
    [
      {
        answer: {
          [`GET repos/${REPO}/rulesets/${RULESET_ID}`]: { rules: {}, conditions: {} },
        },
      },
      `setup: GET repos/${REPO}/rulesets/${RULESET_ID} has no list of rules or no conditions object`,
    ],
    [
      {
        answer: {
          [`GET repos/${REPO}/rulesets/${RULESET_ID}`]: { rules: [], conditions: null },
        },
      },
      `setup: GET repos/${REPO}/rulesets/${RULESET_ID} has no list of rules or no conditions object`,
    ],
    [
      { answer: { [`GET repos/${REPO}/rulesets`]: [{ id: 7, name: "main", target: "tag" }] } },
      `setup: GET repos/${REPO}/rulesets: ruleset "main" targets "tag", not branch`,
    ],
  ])("fails closed naming the call %j", (options, line) => {
    const fake = fakeGitHub(options);
    if (options.repository) delete fake.state.repository.allow_auto_merge;
    expect(runSetup(fake)).toEqual({ code: 1, lines: [line] });
    expect(runSetup(fake, ["--apply"]).lines.at(-1)).toBe(line);
    expect(fake.writes()).toEqual([]);
  });

  it.each([["--appl"], ["diff"], ["toString"], ["--apply", "--offline-check"]])(
    "rejects the arguments %j",
    (...args) => {
      expect(runSetup(fakeGitHub(), args)).toEqual({
        code: 1,
        lines: ["usage: node tools/setup/github.mjs [--apply | --offline-check]"],
      });
    },
  );
});

describe("--apply", () => {
  it("writes nothing when in sync", () => {
    const fake = fakeGitHub();
    expect(runSetup(fake, ["--apply"])).toEqual({ code: 0, lines: ["setup: in sync"] });
    expect(fake.writes()).toEqual([]);
  });

  it.each([
    [{}, { GITHUB_ACTIONS: "true" }, "setup: refused: the Actions token (GITHUB_ACTIONS is true)"],
    [
      {},
      { GH_TOKEN: "ghs_x" },
      "setup: refused: an App installation token (ghs_… in GH_TOKEN or GITHUB_TOKEN)",
    ],
    [
      {},
      { GITHUB_TOKEN: "ghs_y" },
      "setup: refused: an App installation token (ghs_… in GH_TOKEN or GITHUB_TOKEN)",
    ],
    [
      { repository: { permissions: undefined } },
      {},
      `setup: refused: an installation token (GET repos/${REPO} shows no permissions)`,
    ],
    [
      { repository: { permissions: { ...ADMIN, admin: false } } },
      {},
      `setup: refused: a token without admin rights on ${REPO}`,
    ],
    [
      // A read-only token: GitHub omits the merge settings, the refusal still names the token.
      { answer: { [`GET repos/${REPO}`]: { permissions: { admin: false, pull: true } } } },
      {},
      `setup: refused: a token without admin rights on ${REPO}`,
    ],
  ])("refuses %j %j before any write, naming the token", (options, env, line) => {
    const fake = fakeGitHub({ ...options, actions: { can_approve_pull_request_reviews: false } });
    if (options.repository && options.repository.permissions === undefined) {
      delete fake.state.repository.permissions;
    }
    const result = runSetup(fake, ["--apply"], env);
    expect(result).toEqual({
      code: 1,
      lines: [
        line,
        "setup: needs an admin token; run it in your own terminal, not in an agent session",
      ],
    });
    expect(fake.writes()).toEqual([]);
    if (Object.keys(env).length > 0) expect(fake.calls).toEqual([]);
  });

  it("refuses a token that cannot see bypass actors", () => {
    const fake = fakeGitHub({ hideBypass: true, repository: { allow_auto_merge: false } });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(1);
    expect(result.lines.at(-2)).toMatch(/^setup: refused: a token that cannot see bypass actors/);
    expect(fake.writes()).toEqual([]);
  });

  it("enables a ruleset named main that the branch rules do not show", () => {
    const fake = fakeGitHub({ rulesets: [{ ...mainRuleset(), enforcement: "disabled" }] });
    const result = runSetup(fake, ["--apply"]);
    expect(result.lines.slice(0, 7)).toEqual([
      "ruleset: deletion: missing",
      "ruleset: non_fast_forward: missing",
      "ruleset: required_linear_history: missing",
      "ruleset: pull_request: missing",
      "ruleset: required_status_checks: missing",
      // Only rulesets that apply count, so the disabled one's actor is missing too.
      `ruleset: bypass_actors: ${JSON.stringify(ADMIN_ROLE)} expected, not live`,
      "setup: 6 difference(s)",
    ]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-2)).toEqual(["setup: read again:", "setup: in sync"]);
    const [put] = fake.writes();
    expect(put.endpoint).toBe(`repos/${REPO}/rulesets/${RULESET_ID}`);
    expect(put.body.enforcement).toBe("active");
  });

  it("exits 1 when the state cannot be read again", () => {
    const fake = fakeGitHub({ repository: { allow_auto_merge: false }, failReadAfterWrite: true });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(1);
    expect(result.lines.slice(-2)).toEqual([
      `setup: applied repository (PATCH repos/${REPO})`,
      `setup: read again failed: GET repos/${REPO} failed: gh: Server Error (HTTP 500)`,
    ]);
  });

  it("writes each differing item from the expected files, reads again and is idempotent", () => {
    const ruleset = withRule("pull_request", { require_code_owner_review: false });
    ruleset.rules.push({ type: "creation" });
    ruleset.bypass_actors = [EXTRA_ACTOR];
    const fake = fakeGitHub({
      repository: { allow_auto_merge: false, squash_merge_commit_title: "COMMIT_OR_PR_TITLE" },
      actions: { can_approve_pull_request_reviews: false },
      fork: { approval_policy: "first_time_contributors" },
      rulesets: [ruleset],
    });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-7)).toEqual([
      `setup: applied repository (PATCH repos/${REPO})`,
      `setup: applied actions (PUT repos/${REPO}/actions/permissions/workflow)`,
      `setup: applied fork_pr_approval (PUT repos/${REPO}/actions/permissions/fork-pr-contributor-approval)`,
      `setup: applied ruleset (PUT repos/${REPO}/rulesets/${RULESET_ID})`,
      "setup: read again:",
      "note: ruleset: extra live rule creation (kept)",
      "setup: in sync",
    ]);
    const [patch, actions, fork, put] = fake.writes();
    expect(patch).toEqual({
      method: "PATCH",
      endpoint: `repos/${REPO}`,
      body: {
        allow_auto_merge: true,
        squash_merge_commit_title: "PR_TITLE",
        squash_merge_commit_message: "PR_BODY",
      },
    });
    expect(actions.body).toEqual(SETTINGS.actions);
    expect(fork.body).toEqual(SETTINGS.fork_pr_approval);
    expect(put.body.bypass_actors).toEqual([ADMIN_ROLE]);
    expect(put.body.enforcement).toBe("active");
    expect(put.body.rules.map((rule) => rule.type)).toContain("creation");
    expect(
      put.body.rules.find((rule) => rule.type === "pull_request").parameters
        .require_code_owner_review,
    ).toBe(true);
    const before = fake.writes().length;
    expect(runSetup(fake, ["--apply"])).toEqual({
      code: 0,
      lines: ["note: ruleset: extra live rule creation (kept)", "setup: in sync"],
    });
    expect(fake.writes()).toHaveLength(before);
  });

  it("creates the ruleset when none is named main", () => {
    const fake = fakeGitHub({ rulesets: [] });
    expect(runSetup(fake, ["--apply"]).code).toBe(0);
    const [post] = fake.writes();
    expect(post.method).toBe("POST");
    expect(post.endpoint).toBe(`repos/${REPO}/rulesets`);
    expect(post.body.conditions).toEqual({
      ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] },
    });
  });

  it("reports applied, failed and not applied items when a write fails", () => {
    const fake = fakeGitHub({
      repository: { allow_auto_merge: false },
      actions: { can_approve_pull_request_reviews: false },
      rulesets: [withRule("pull_request", { require_code_owner_review: false })],
      failOn: `PUT repos/${REPO}/actions/permissions/workflow`,
    });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(1);
    expect(result.lines.slice(-3)).toEqual([
      `setup: applied repository (PATCH repos/${REPO})`,
      `setup: failed actions: PUT repos/${REPO}/actions/permissions/workflow failed: gh: Server Error (HTTP 500)`,
      "setup: not applied ruleset",
    ]);
    expect(fake.writes().map((call) => call.method)).toEqual(["PATCH", "PUT"]);
  });

  it("exits 1 when the state read again still differs", () => {
    const fake = fakeGitHub({ repository: { allow_auto_merge: false }, ignoreWrites: true });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(1);
    expect(result.lines.slice(-3)).toEqual([
      "setup: read again:",
      "repository.allow_auto_merge: live false, expected true",
      "setup: 1 difference(s)",
    ]);
  });

  it("creates the pages site with a POST when Pages is off", () => {
    const fake = fakeGitHub({ pages: null });
    expect(runSetup(fake)).toEqual({
      code: 1,
      lines: ['pages: live off, expected "workflow"', "setup: 1 difference(s)"],
    });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-3)).toEqual([
      `setup: applied pages (POST repos/${REPO}/pages)`,
      "setup: read again:",
      "setup: in sync",
    ]);
    expect(fake.writes()).toEqual([
      { method: "POST", endpoint: `repos/${REPO}/pages`, body: { build_type: "workflow" } },
    ]);
  });

  it("updates a pages site that builds from a branch with a PUT", () => {
    const fake = fakeGitHub({ pages: { build_type: "legacy", source: { branch: "main" } } });
    expect(runSetup(fake).lines).toEqual([
      'pages.build_type: live "legacy", expected "workflow"',
      "setup: 1 difference(s)",
    ]);
    expect(runSetup(fake, ["--apply"]).code).toBe(0);
    expect(fake.writes()).toEqual([
      { method: "PUT", endpoint: `repos/${REPO}/pages`, body: { build_type: "workflow" } },
    ]);
  });

  it("writes nothing for a pages site that already builds from a workflow", () => {
    const fake = fakeGitHub({
      pages: { build_type: "workflow", html_url: "https://example.test/" },
    });
    expect(runSetup(fake, ["--apply"])).toEqual({ code: 0, lines: ["setup: in sync"] });
    expect(fake.writes()).toEqual([]);
  });

  it("fails naming the call when the pages read fails with anything but 404", () => {
    const fake = fakeGitHub({ failOn: `GET repos/${REPO}/pages` });
    expect(runSetup(fake, ["--apply"])).toEqual({
      code: 1,
      lines: [`setup: GET repos/${REPO}/pages failed: gh: Server Error (HTTP 500)`],
    });
    expect(fake.writes()).toEqual([]);
  });

  it("fails naming the call when a pages answer has no build_type", () => {
    const fake = fakeGitHub({ answer: { [`GET repos/${REPO}/pages`]: { html_url: "x" } } });
    expect(runSetup(fake)).toEqual({
      code: 1,
      lines: [`setup: GET repos/${REPO}/pages has no field build_type`],
    });
  });
});

describe("the expected admin bypass actor", () => {
  it("missing live is a difference that --apply sets", () => {
    const fake = fakeGitHub({ rulesets: [mainRuleset(LIVE_RULES, [])] });
    expect(runSetup(fake)).toEqual({
      code: 1,
      lines: [
        `ruleset: bypass_actors: ${JSON.stringify(ADMIN_ROLE)} expected, not live`,
        "setup: 1 difference(s)",
      ],
    });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-2)).toEqual(["setup: read again:", "setup: in sync"]);
    expect(fake.writes().map((call) => call.body.bypass_actors)).toEqual([[ADMIN_ROLE]]);
  });
});

describe("the owner's run before the apply (#129)", () => {
  // Today's live state: the rules captured before #129, no bypass actor, Actions may not approve.
  const today = () =>
    fakeGitHub({
      actions: { can_approve_pull_request_reviews: false },
      rulesets: [mainRuleset(BEFORE_APPLY_RULES, [])],
    });
  const DIFF = [
    "ruleset: pull_request.dismiss_stale_reviews_on_push: expected true, got false",
    "ruleset: pull_request.require_code_owner_review: expected true, got false",
    "ruleset: pull_request.required_approving_review_count: expected 1, got 0",
    `ruleset: bypass_actors: ${JSON.stringify(ADMIN_ROLE)} expected, not live`,
    "actions.can_approve_pull_request_reviews: live false, expected true",
    "setup: 5 difference(s)",
  ];

  it("the diff before the apply names exactly the delta and writes nothing", () => {
    const fake = today();
    expect(runSetup(fake)).toEqual({ code: 1, lines: DIFF });
    expect(fake.writes()).toEqual([]);
  });

  it("--apply before the apply writes the Actions setting, then the ruleset, and ends in sync", () => {
    const fake = today();
    const result = runSetup(fake, ["--apply"]);
    expect(result).toEqual({
      code: 0,
      lines: [
        ...DIFF,
        `setup: applied actions (PUT repos/${REPO}/actions/permissions/workflow)`,
        `setup: applied ruleset (PUT repos/${REPO}/rulesets/${RULESET_ID})`,
        "setup: read again:",
        "setup: in sync",
      ],
    });
    const [actions, put] = fake.writes();
    expect(actions.body).toEqual({
      default_workflow_permissions: "read",
      can_approve_pull_request_reviews: true,
    });
    expect(put.body.bypass_actors).toEqual([ADMIN_ROLE]);
    expect(put.body.rules.find((rule) => rule.type === "pull_request").parameters).toMatchObject({
      required_approving_review_count: 1,
      require_code_owner_review: true,
      dismiss_stale_reviews_on_push: true,
      require_last_push_approval: false,
    });
  });
});

describe("fork pull request approval (#737)", () => {
  const ENDPOINT = `repos/${REPO}/actions/permissions/fork-pr-contributor-approval`;

  it("the settings make every external contributor's fork pull request wait for approval", () => {
    expect(EXPECTED.settings.fork_pr_approval).toEqual({
      approval_policy: "all_external_contributors",
    });
  });

  it.each(["first_time_contributors", "first_time_contributors_new_to_github"])(
    "a live %s is one difference that --apply writes with one PUT, then is in sync",
    (live) => {
      const fake = fakeGitHub({ fork: { approval_policy: live } });
      const line = `fork_pr_approval.approval_policy: live "${live}", expected "all_external_contributors"`;
      expect(runSetup(fake)).toEqual({ code: 1, lines: [line, "setup: 1 difference(s)"] });
      expect(fake.writes()).toEqual([]);
      expect(runSetup(fake, ["--apply"])).toEqual({
        code: 0,
        lines: [
          line,
          "setup: 1 difference(s)",
          `setup: applied fork_pr_approval (PUT ${ENDPOINT})`,
          "setup: read again:",
          "setup: in sync",
        ],
      });
      expect(fake.writes()).toEqual([
        { method: "PUT", endpoint: ENDPOINT, body: SETTINGS.fork_pr_approval },
      ]);
      expect(runSetup(fake)).toEqual({ code: 0, lines: ["setup: in sync"] });
    },
  );

  it.each([
    [{ failOn: `GET ${ENDPOINT}` }, `setup: GET ${ENDPOINT} failed: gh: Server Error (HTTP 500)`],
    [
      { answer: { [`GET ${ENDPOINT}`]: {} } },
      `setup: GET ${ENDPOINT} has no field approval_policy`,
    ],
  ])("a read that fails or lacks the policy %j fails closed naming the call", (options, line) => {
    const fake = fakeGitHub({ ...options, repository: { allow_auto_merge: false } });
    expect(runSetup(fake, ["--apply"])).toEqual({ code: 1, lines: [line] });
    expect(fake.writes()).toEqual([]);
  });
});

describe("the Actions policy (#660)", () => {
  const TARGET = ".github/workflows/protected-paths.yml";
  const EVENTS = (events) => [
    { type: "restrict_action_events", parameters: { allowed_events: events } },
  ];

  it("the policy from the settings allows only pull_request_target, only for protected-paths", () => {
    expect(EXPECTED.settings.actions_policy).toEqual({
      name: "protected-paths judge",
      enforcement: "active",
      conditions: { workflow_path: { include: [TARGET], exclude: [] } },
      rules: EVENTS(["pull_request_target"]),
    });
  });

  it("the policy GitHub answers, in its own key order, is in sync", () => {
    const other = livePolicy({ name: "other", enforcement: "disabled" });
    const fake = fakeGitHub({ policies: [other, livePolicy({ id: 7 })] });
    expect(runSetup(fake)).toEqual({ code: 0, lines: ["setup: in sync"] });
    expect(fake.calls.map((call) => call.endpoint)).toContain(`repos/${REPO}/actions/policies/7`);
  });

  it("a missing policy is a drift that --apply plans as a POST of the settings' policy", () => {
    const other = livePolicy({ name: "other", id: 9, enforcement: "disabled" });
    const fake = fakeGitHub({ policies: [other] });
    expect(runSetup(fake)).toEqual({
      code: 1,
      lines: [
        'actions_policy: live none, expected "protected-paths judge"',
        "setup: 1 difference(s)",
      ],
    });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-3)).toEqual([
      `setup: applied actions_policy (POST repos/${REPO}/actions/policies)`,
      "setup: read again:",
      "setup: in sync",
    ]);
    expect(fake.writes()).toEqual([
      { method: "POST", endpoint: `repos/${REPO}/actions/policies`, body: SETTINGS.actions_policy },
    ]);
  });

  it.each([
    [
      "allows other events",
      { rules: EVENTS(["pull_request_target", "issue_comment"]) },
      `actions_policy.rules: live ${JSON.stringify(EVENTS(["pull_request_target", "issue_comment"]))}, expected ${JSON.stringify(EVENTS(["pull_request_target"]))}`,
    ],
    [
      "targets other workflows",
      { conditions: { workflow_path: { exclude: [], include: ["~ALL"] } } },
      `actions_policy.conditions: live {"workflow_path":{"exclude":[],"include":["~ALL"]}}, expected {"workflow_path":{"include":["${TARGET}"],"exclude":[]}}`,
    ],
    [
      "targets every workflow by leaving out the condition",
      { conditions: undefined },
      `actions_policy.conditions: live none, expected {"workflow_path":{"include":["${TARGET}"],"exclude":[]}}`,
    ],
    [
      "is disabled",
      { enforcement: "disabled" },
      'actions_policy.enforcement: live "disabled", expected "active"',
    ],
  ])("a policy that %s is a drift that --apply replaces with a PUT", (_, change, line) => {
    const fake = fakeGitHub({ policies: [livePolicy(change)] });
    expect(runSetup(fake)).toEqual({ code: 1, lines: [line, "setup: 1 difference(s)"] });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(0);
    expect(result.lines.slice(-3)).toEqual([
      `setup: applied actions_policy (PUT repos/${REPO}/actions/policies/${POLICY_ID})`,
      "setup: read again:",
      "setup: in sync",
    ]);
    expect(fake.writes()).toEqual([
      {
        method: "PUT",
        endpoint: `repos/${REPO}/actions/policies/${POLICY_ID}`,
        body: SETTINGS.actions_policy,
      },
    ]);
  });

  it.each([
    [
      { message: "x" },
      `setup: GET repos/${REPO}/actions/policies did not answer a list of policies`,
    ],
    [
      { policies: [{ name: "protected-paths judge", id: "24212" }] },
      `setup: GET repos/${REPO}/actions/policies: policy "protected-paths judge" has no integer id`,
    ],
  ])("a policy list %j fails closed naming the call", (answer, line) => {
    const fake = fakeGitHub({ answer: { [`GET repos/${REPO}/actions/policies`]: answer } });
    expect(runSetup(fake, ["--apply"])).toEqual({ code: 1, lines: [line] });
    expect(fake.writes()).toEqual([]);
  });

  it("rejects a policy with an unknown enforcement naming the key", () => {
    const json = structuredClone(SETTINGS);
    json.actions_policy.enforcement = "on";
    expect(() => parseRepoSettings(json)).toThrow(
      /"actions_policy\.enforcement" must be one of "active", "disabled", "evaluate", got "on"/,
    );
  });

  it.each([
    [{ rules: [] }, /"actions_policy\.rules" must list at least one rule/],
    [{ rules: [42] }, /"actions_policy\.rules\.0" must be an object whose type is one of/],
    [
      { rules: [{ type: "restrict_events", parameters: { allowed_events: [] } }] },
      /"actions_policy\.rules\.0" must be an object whose type is one of/,
    ],
    [
      { rules: [{ type: "restrict_action_events" }] },
      /"actions_policy\.rules\.0\.parameters" must hold only the list allowed_events/,
    ],
    [
      { rules: [{ ...EVENTS(["pull_request_target"])[0], enforcement: "active" }] },
      /"actions_policy\.rules\.0\.enforcement" is not a known key/,
    ],
    [
      { rules: EVENTS([]) },
      /"actions_policy\.rules\.0\.parameters\.allowed_events" must not be empty/,
    ],
    [
      { rules: EVENTS(["pull_request_target", "pull_request_targets"]) },
      /"actions_policy\.rules\.0\.parameters\.allowed_events\.1" must be one of GitHub's event names, got "pull_request_targets"/,
    ],
    [
      {
        rules: [
          {
            type: "restrict_actions_actors",
            parameters: { allowed_actors: [{ id: "5", type: "User" }] },
          },
        ],
      },
      /"actions_policy\.rules\.0\.parameters\.allowed_actors\.0" must be an object of an integer id/,
    ],
    [
      {
        rules: [
          {
            type: "restrict_actions_actors",
            parameters: { allowed_actors: [{ id: 5, type: "Robot" }] },
          },
        ],
      },
      /"actions_policy\.rules\.0\.parameters\.allowed_actors\.0" must be an object of an integer id/,
    ],
    [
      { conditions: { workflow_path: { include: [], exclude: [] } } },
      /"actions_policy\.conditions\.workflow_path\.include" must list at least one workflow path/,
    ],
    [
      { conditions: { workflow_path: { include: [TARGET, ""], exclude: [] } } },
      /"actions_policy\.conditions\.workflow_path\.include" must list at least one workflow path, none empty/,
    ],
  ])(
    "rejects the policy contents %j naming the key, also in --offline-check",
    (change, message) => {
      const json = structuredClone(SETTINGS);
      Object.assign(json.actions_policy, change);
      expect(() => parseRepoSettings(json)).toThrow(message);
      const root = treeWith(json);
      try {
        const result = setup({ args: ["--offline-check"], gh: () => failure, env: {}, root });
        expect(result.code).toBe(1);
        expect(result.lines).toHaveLength(1);
        expect(result.lines[0]).toMatch(message);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ["a glob over every workflow", { include: [".github/workflows/*.yml"], exclude: [] }],
    ["**", { include: ["**"], exclude: [] }],
    ["**/*.yml", { include: ["**/*.yml"], exclude: [] }],
    ["**/protected-paths.yml", { include: ["**/protected-paths.yml"], exclude: [] }],
    ["*/workflows/*.yml", { include: ["*/workflows/*.yml"], exclude: [] }],
    ["another case", { include: [".GitHub/Workflows/*.yml"], exclude: [] }],
    ["an exclude in another case", { include: ["**"], exclude: [TARGET.toUpperCase()] }],
    [
      "a pattern this matcher cannot read",
      { include: [".github/workflows/{a,b}.yml"], exclude: [] },
    ],
    ["~ALL", { include: ["~ALL"], exclude: [] }],
    ["an empty include", { include: [], exclude: [] }],
    ["no workflow condition", undefined],
  ])("another active policy with %s over protected-paths is a drift --apply leaves", (_, path) => {
    const other = livePolicy({
      id: 8,
      name: "lockdown",
      conditions: path === undefined ? undefined : { workflow_path: path },
      rules: EVENTS(["push"]),
    });
    const fake = fakeGitHub({ policies: [livePolicy(), other] });
    const line = `actions_policy: policy "lockdown" (id 8) also applies to ${TARGET}; GitHub applies both, so it may block what this one allows: change or delete it by hand`;
    expect(runSetup(fake)).toEqual({ code: 1, lines: [line, "setup: 1 difference(s)"] });
    const result = runSetup(fake, ["--apply"]);
    expect(result.code).toBe(1);
    expect(result.lines.slice(-2)).toEqual([line, "setup: 1 difference(s)"]);
    expect(fake.writes()).toEqual([]);
  });

  it("another active policy that restricts actors over protected-paths is a drift", () => {
    const actors = {
      type: "restrict_actions_actors",
      parameters: { allowed_actors: [{ id: 5, type: "RepositoryRole" }] },
    };
    const other = livePolicy({ id: 8, name: "lockdown", rules: [actors] });
    const fake = fakeGitHub({ policies: [livePolicy(), other] });
    expect(runSetup(fake).lines).toEqual([
      `actions_policy: policy "lockdown" (id 8) also applies to ${TARGET}; GitHub applies both, so it may block what this one allows: change or delete it by hand`,
      "setup: 1 difference(s)",
    ]);
  });

  it.each([
    ["disabled", { enforcement: "disabled" }],
    ["in evaluate mode", { enforcement: "evaluate" }],
    [
      "over other workflows",
      { conditions: { workflow_path: { include: ["a.yml"], exclude: [] } } },
    ],
    [
      "excluding protected-paths",
      { conditions: { workflow_path: { include: ["~ALL"], exclude: [TARGET] } } },
    ],
    [
      "over every workflow that allows pull_request_target among other events",
      {
        conditions: { workflow_path: { include: ["**"], exclude: [] } },
        rules: EVENTS(["push", "pull_request_target"]),
      },
    ],
  ])("another policy %s is no drift", (_, change) => {
    const other = livePolicy({ id: 8, name: "lockdown", rules: EVENTS(["push"]), ...change });
    expect(runSetup(fakeGitHub({ policies: [other, livePolicy()] }))).toEqual({
      code: 0,
      lines: ["setup: in sync"],
    });
  });

  it("a policy whose rules GitHub lists in another order is in sync", () => {
    const actors = {
      type: "restrict_actions_actors",
      parameters: { allowed_actors: [{ id: 5, type: "RepositoryRole" }] },
    };
    const json = structuredClone(SETTINGS);
    json.actions_policy.rules = [...EVENTS(["pull_request_target"]), actors];
    const root = treeWith(json);
    try {
      const live = livePolicy({ rules: [actors, ...EVENTS(["pull_request_target"])] });
      const fake = fakeGitHub({ policies: [live] });
      expect(setup({ args: [], gh: fake.gh, env: {}, root })).toEqual({
        code: 0,
        lines: ["setup: in sync"],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("rulesetBody", () => {
  it("keeps extra live rules and checks and sets the expected bypass actors", () => {
    const live = withRule("required_status_checks", {
      required_status_checks: [{ context: "audit", integration_id: 15368 }],
    });
    live.rules.push({ type: "creation" });
    live.bypass_actors = [EXTRA_ACTOR];
    const body = rulesetBody(EXPECTED.ruleset, live);
    expect(body.bypass_actors).toEqual([ADMIN_ROLE]);
    expect(body.rules.map((rule) => rule.type)).toContain("creation");
    const checks = body.rules.find((rule) => rule.type === "required_status_checks").parameters;
    expect(checks.required_status_checks.map((check) => check.context)).toEqual([
      "audit",
      "gate",
      "gate-exec",
      "workflow-lint",
    ]);
  });
});

describe("--offline-check", () => {
  it("validates both expected files without calling gh", () => {
    const fake = fakeGitHub();
    expect(runSetup(fake, ["--offline-check"])).toEqual({
      code: 0,
      lines: ["setup: expected files ok"],
    });
    expect(fake.calls).toEqual([]);
  });
});
