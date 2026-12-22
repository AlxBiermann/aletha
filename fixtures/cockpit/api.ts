// GitHub's answers to `aletha cockpit fetch` for the repository acme/widgets, as its tests and its
// drive serve them. Texts nobody may keep start with PLANTED, and every login ends in `-login`:
// neither may reach the snapshot or the output.

const HEAD_3 = "3".repeat(40);
const HEAD_5 = "5".repeat(40);
const HEAD_8 = "8".repeat(40);
const KEY = "c".repeat(64);
const URL = "https://github.com/acme/widgets";
const FILES_CURSOR = "ZmlsZXMtMg";
const PULLS_CURSOR = "cHVsbHMtMg";

const user = (name: string) => ({ __typename: "User", login: `${name}-login` });
const bot = (login: string) => ({ __typename: "Bot", login });
const list = (nodes: readonly object[], endCursor: string | null = null) => ({
  pageInfo: { hasNextPage: endCursor !== null, endCursor },
  nodes,
});
const run = (name: string, conclusion: string | null, title: string | null = null) => ({
  __typename: "CheckRun",
  name,
  conclusion,
  title,
});
const commits = (oid: string, contexts: readonly object[]) => ({
  nodes: [{ commit: { oid, statusCheckRollup: { contexts: list(contexts) } } }],
});
const pageComment = (artifact: string, sha: string) =>
  `<!-- aletha:evidence-page -->\n### Evidence page\n\n[Open the evidence page](${URL}/actions/runs/70/artifacts/${artifact}) of \`${sha}\`: PLANTED-COMMENT\n`;

const PULL_3 = {
  number: 3,
  title: `Greet\u001b[31m visitors\n${"by name ".repeat(40)}`,
  body: "PLANTED-BODY",
  headRefOid: HEAD_3,
  headRefName: "agent/30-greeting",
  baseRefName: "main",
  isDraft: false,
  createdAt: "2026-12-18T09:00:00Z",
  author: bot("widget-agent-login"),
  autoMergeRequest: { enabledAt: "2026-12-18T09:05:00Z" },
  files: list([{ path: "src/greeting.ts", changeType: "MODIFIED" }], FILES_CURSOR),
  reviews: list([
    { state: "APPROVED", body: "PLANTED-REVIEW", commit: { oid: HEAD_3 }, author: user("ada") },
    { state: "CHANGES_REQUESTED", commit: null, author: user("grace") },
    { state: "APPROVED", commit: { oid: HEAD_3 }, author: bot("review-bot-login") },
  ]),
  threads: list([{ isResolved: false }, { isResolved: true }, { isResolved: false }]),
  comments: list([
    { body: pageComment("666", "3333333"), author: user("mallory") },
    { body: pageComment("8", "1111111"), author: bot("github-actions") },
    { body: pageComment("9", "3333333"), author: bot("github-actions") },
  ]),
  commits: commits(HEAD_3, [
    run("aletha/evidence", "SUCCESS", "3 checks passed"),
    run("aletha/guardrails", "FAILURE", "1 of 4 checks failed: PLANTED-ID"),
    run("gate", null, "PLANTED-TITLE"),
    { __typename: "StatusContext", context: "ci/legacy", state: "ERROR" },
  ]),
};

const PULL_5 = {
  ...PULL_3,
  number: 5,
  title: "Fix a typo",
  headRefOid: HEAD_5,
  headRefName: "fix-typo",
  isDraft: true,
  author: user("linus"),
  autoMergeRequest: null,
  files: list([{ path: "docs/new.md", changeType: "RENAMED" }]),
  reviews: list([]),
  threads: list([]),
  comments: list([]),
  commits: { nodes: [{ commit: { oid: HEAD_5, statusCheckRollup: null } }] },
};

const PULL_8 = {
  ...PULL_5,
  number: 8,
  title: "Broken evidence",
  headRefOid: HEAD_8,
  headRefName: "agent/80-broken",
  isDraft: false,
  author: null,
  files: list([{ path: ".aletha/evidence/80/evidence.json", changeType: "ADDED" }]),
};

const proof = (issue: number, extra: object = {}) => ({
  id: "P1",
  claim: "PLANTED-CLAIM",
  command: "PLANTED-COMMAND",
  expectExit: 0,
  exitCode: 0,
  transcript: `.aletha/evidence/${String(issue)}/P1.txt`,
  sourceHash: "b".repeat(64),
  changeHash: KEY,
  ...extra,
});
const media = [
  { kind: "video", path: ".aletha/.cache/drive/a/walk.webm" },
  { kind: "trace", path: ".aletha/.cache/drive/a/walk.zip" },
];
const BUNDLES: Readonly<Record<number, object>> = {
  30: { schema: 1, issue: 30, runs: [proof(30, { artifacts: media })] },
  80: { schema: 1, issue: 80, runs: [proof(80, { PLANTED: 1 })] },
};

const repository = (value: object) => ({ data: { repository: value } });
const pulls = (nodes: readonly object[], cursor: string | null) =>
  repository({ url: URL, defaultBranchRef: { name: "main" }, pullRequests: list(nodes, cursor) });

/** What the stub answers: a status and the JSON of the body. */
export interface Answer {
  readonly status: number;
  readonly json: unknown;
}

const ok = (json: unknown): Answer => ({ status: 200, json });
const MISSING: Answer = { status: 404, json: { message: "Not Found" } };

function graphql(body: string): Answer {
  const { variables } = JSON.parse(body) as {
    variables: { number?: number; cursor: string | null };
  };
  if (variables.number === 3 && variables.cursor === FILES_CURSOR) {
    const files = list([{ path: "src/farewell.ts", changeType: "ADDED" }]);
    return ok(repository({ pullRequest: { headRefOid: HEAD_3, files } }));
  }
  if (variables.cursor === null) return ok(pulls([PULL_3], PULLS_CURSOR));
  return ok(pulls([PULL_5, PULL_8], null));
}

/** What main requires: a check by a ruleset, a workflow by its file, and a check by protection. */
const RULES = [
  { type: "deletion" },
  {
    type: "required_status_checks",
    parameters: { required_status_checks: [{ context: "gate", integration_id: 15368 }] },
  },
  { type: "workflows", parameters: { workflows: [{ path: ".github/workflows/audit.yml" }] } },
];
const BRANCH = { protection: { required_status_checks: { contexts: ["ci/legacy", "gate"] } } };

const issue = (association: string, type: string) =>
  ok({
    title: "PLANTED-ISSUE",
    body: "PLANTED-ISSUE-BODY",
    author_association: association,
    user: { login: "issue-author-login", type },
  });

const ISSUES: Readonly<Record<number, Answer>> = {
  30: issue("OWNER", "User"),
  80: issue("NONE", "User"),
};

/** The answer to one request; `path` is the path with its query. */
export function answerOf(method: string, path: string, body: string): Answer {
  if (method === "POST" && path === "/graphql") return graphql(body);
  if (path === "/repos/acme/widgets/rules/branches/main?per_page=100") return ok(RULES);
  if (path === "/repos/acme/widgets/branches/main") return ok(BRANCH);
  const ticket = /^\/repos\/acme\/widgets\/issues\/(\d+)$/.exec(path)?.[1];
  if (ticket !== undefined) return ISSUES[Number(ticket)] ?? MISSING;
  const [, folder, file] =
    /^\/repos\/acme\/widgets\/contents\/\.aletha\/evidence\/(\d+)(\/evidence\.json)?\?ref=[0-9a-f]{40}$/.exec(
      path,
    ) ?? [];
  const bundle = BUNDLES[Number(folder)];
  if (bundle === undefined) return MISSING;
  const names = ["evidence.json", "P1.txt", "summary.md"];
  if (file === undefined) return ok(names.map((name) => ({ name, type: "file", size: 1 })));
  // GitHub breaks the lines of its base64.
  const content = Buffer.from(JSON.stringify(bundle)).toString("base64").replace(/.{60}/g, "$&\n");
  return ok({ name: "evidence.json", type: "file", encoding: "base64", content });
}

/** What `fetch` writes of these answers, but for `fetchedAt`. */
export const EXPECTED_OPEN = {
  schema: 1,
  repo: "acme/widgets",
  url: URL,
  defaultBranch: "main",
  required: [{ base: "main", known: true, checks: ["ci/legacy", "gate"] }],
  pulls: [
    {
      number: 3,
      title: `Greet [31m visitors ${"by name ".repeat(40)}`.slice(0, 199).trimEnd().concat("…"),
      headSha: HEAD_3,
      headBranch: "agent/30-greeting",
      base: "main",
      draft: false,
      createdAt: "2026-12-18T09:00:00Z",
      author: "bot",
      files: ["src/greeting.ts", "src/farewell.ts"],
      renamed: [],
      checks: [
        { name: "aletha/evidence", conclusion: "success", counts: { passed: 3, total: 3 } },
        { name: "aletha/guardrails", conclusion: "failure", counts: { passed: 3, total: 4 } },
        { name: "gate", conclusion: null, counts: null },
        { name: "ci/legacy", conclusion: "failure", counts: null },
      ],
      reviews: [
        { state: "APPROVED", commit: HEAD_3 },
        { state: "CHANGES_REQUESTED", commit: null },
      ],
      unresolvedThreads: 2,
      autoMerge: true,
      evidencePage: `${URL}/actions/runs/70/artifacts/9`,
      ticket: { number: 30, author: "member" },
      evidence: {
        state: "valid",
        proofs: [{ id: "P1", exitCode: 0, expectExit: 0, changeHash: KEY, media: 1 }],
      },
    },
    {
      number: 5,
      title: "Fix a typo",
      headSha: HEAD_5,
      headBranch: "fix-typo",
      base: "main",
      draft: true,
      createdAt: "2026-12-18T09:00:00Z",
      author: "human",
      files: ["docs/new.md"],
      renamed: ["docs/new.md"],
      checks: [],
      reviews: [],
      unresolvedThreads: 0,
      autoMerge: false,
      evidencePage: null,
      ticket: null,
      evidence: { state: "none" },
    },
    {
      number: 8,
      title: "Broken evidence",
      headSha: HEAD_8,
      headBranch: "agent/80-broken",
      base: "main",
      draft: false,
      createdAt: "2026-12-18T09:00:00Z",
      author: "unknown",
      files: [".aletha/evidence/80/evidence.json"],
      renamed: [],
      checks: [],
      reviews: [],
      unresolvedThreads: 0,
      autoMerge: false,
      evidencePage: null,
      ticket: { number: 80, author: "stranger" },
      evidence: {
        state: "invalid",
        problem: '.aletha/evidence/80/evidence.json: runs.0: Unrecognized key: "PLANTED"',
      },
    },
  ],
};
