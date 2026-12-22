// GitHub's REST and GraphQL answers for one repository, in memory: what the tests and the drivers of
// `aletha factory merge`, `watch` and `revert` talk to instead of GitHub. It holds only the calls
// those commands make and refuses every other one, so an unexpected call fails a test.
import { createHash } from "node:crypto";

export interface StubCheck {
  name: string;
  conclusion?: string | null;
  status?: string;
  app?: number;
  required?: boolean;
  /** The commit it judged; default: the pull request's head. */
  oid?: string;
}

export interface StubPull {
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  fork: boolean;
  headRef: string;
  head: string;
  base: string;
  author: string | null;
  armed: boolean;
  issues: number[];
  files: { filename: string; previous_filename?: string }[];
  /** GitHub's count; default: `files`. */
  changedFiles?: number;
  mergeState: string;
  reviews: string[];
  /** Whether each review thread is resolved. */
  threads: boolean[];
  checks: StubCheck[];
  mergeCommit: string | null;
}

export interface StubIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  bot: boolean;
  association: string;
}

export interface StubAnswer {
  readonly status: number;
  readonly json: unknown;
}

export interface Body {
  readonly [key: string]: unknown;
  readonly query?: string;
  readonly variables?: Readonly<Record<string, unknown>>;
}

export const stubSha = (text: string): string => createHash("sha1").update(text).digest("hex");

const ok = (json: unknown): StubAnswer => ({ status: 200, json });
const no = (status: number, message: string): StubAnswer => ({ status, json: { message } });

/** The three checks of Aletha's gate, green and required. */
export const greenChecks = (): StubCheck[] =>
  ["aletha/guardrails", "aletha/evidence", "aletha/feature-map"].map((name) => ({
    name,
    conclusion: "SUCCESS",
    required: true,
  }));

/** An open pull request that changes one source file, green and ready. */
export function stubPull(number: number, change: Partial<StubPull> = {}): StubPull {
  return {
    number,
    title: `Change ${String(number)}`,
    state: "OPEN",
    draft: false,
    fork: false,
    headRef: `agent/${String(number)}-change`,
    head: stubSha(`head of ${String(number)}`),
    base: "main",
    author: "agent-of-acme",
    armed: false,
    issues: [],
    files: [{ filename: `src/part-${String(number)}.ts` }],
    mergeState: "CLEAN",
    reviews: [],
    threads: [],
    checks: greenChecks(),
    mergeCommit: null,
    ...change,
  };
}

const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

function pullNode(pull: StubPull) {
  const checks = pull.checks.map(({ name, conclusion = null, status, app = 15368, required }) => ({
    __typename: "CheckRun",
    name,
    status: status ?? (conclusion === null ? "IN_PROGRESS" : "COMPLETED"),
    conclusion,
    isRequired: required ?? false,
    checkSuite: { app: { databaseId: app } },
  }));
  return {
    id: `PR_${String(pull.number)}`,
    number: pull.number,
    title: pull.title,
    state: pull.state,
    isDraft: pull.draft,
    isCrossRepository: pull.fork,
    headRefName: pull.headRef,
    headRefOid: pull.head,
    baseRefName: pull.base,
    changedFiles: pull.changedFiles ?? pull.files.length,
    mergeStateStatus: pull.mergeState,
    author: pull.author === null ? null : { login: pull.author },
    mergeCommit: pull.mergeCommit === null ? null : { oid: pull.mergeCommit },
    autoMergeRequest: pull.armed ? { enabledAt: "2026-12-22T08:00:00Z" } : null,
    closingIssuesReferences: { nodes: pull.issues.map((number) => ({ number })) },
    latestOpinionatedReviews: page(pull.reviews.map((state) => ({ state }))),
    reviewThreads: page(pull.threads.map((isResolved) => ({ isResolved }))),
    commits: {
      nodes: [
        {
          commit: {
            oid: pull.checks[0]?.oid ?? pull.head,
            statusCheckRollup: checks.length === 0 ? null : { contexts: page(checks) },
          },
        },
      ],
    },
  };
}

export class GithubStub {
  readonly repo = "acme/shop";
  readonly branch = "main";
  tip: string;
  readonly pulls = new Map<number, StubPull>();
  readonly issues: StubIssue[] = [];
  readonly comments = new Map<number, string[]>();
  readonly statuses = new Map<string, { context: string; state: string }[]>();
  /** The files of the branch `aletha/audit`; null before the branch exists. */
  audit: Map<string, string> | null = new Map();
  /** What `GET /git/commits` says of a merge; `onMerge` may set it for a merge onto another tip. */
  readonly landed = new Map<string, { parent: string; message: string }>();
  /** Every call that changes something but the audit log, in order. */
  readonly writes: string[] = [];
  /** Answers instead of the stub, by `<METHOD> <path after the repository>` or `<mutation>`. */
  readonly faults = new Map<string, () => StubAnswer | null>();
  /** Looks at every call first; `undefined` lets the stub answer, null breaks the connection. */
  intercept: (name: string, body: Body) => StubAnswer | null | undefined = () => undefined;
  /** Makes the merge commit; default: one in memory. */
  onMerge: (pull: StubPull, title: string, message: string) => string = (pull) =>
    stubSha(`merge of ${pull.head}`);
  #next = 900;

  constructor(tip: string) {
    this.tip = tip;
  }

  add(...pulls: StubPull[]): this {
    for (const pull of pulls) this.pulls.set(pull.number, pull);
    return this;
  }

  pull(number: number): StubPull {
    const pull = this.pulls.get(number);
    if (pull === undefined) throw new Error(`the stub has no pull request #${String(number)}`);
    return pull;
  }

  /** The audit log as `<automation> <action> <subject> <outcome>` per line. */
  log(): string[] {
    const lines = [...(this.audit?.values() ?? [])].join("").split("\n").filter(Boolean);
    return lines.map((line) => {
      const entry = JSON.parse(line) as Record<string, string>;
      return ["automation", "action", "subject", "outcome"].map((key) => entry[key]).join(" ");
    });
  }

  /** The answer to one request; null is a connection that breaks. */
  answer(method: string, url: URL, text: string | null): StubAnswer | null {
    const body = text === null ? {} : (JSON.parse(text) as Body);
    const path = url.pathname.replace(`/repos/${this.repo}`, "").replace(/^\//, "");
    const name = body.query === undefined ? `${method} ${path}` : this.#operation(body.query);
    const caught = this.intercept(name, body);
    if (caught !== undefined) return caught;
    const fault = this.faults.get(name);
    if (fault !== undefined) return fault();
    if (body.query !== undefined) return this.#graphql(name, body.variables ?? {});
    return this.#rest(method, path, url, body);
  }

  #operation(query: string): string {
    return /(enable|disable)PullRequestAutoMerge/.exec(query)?.[1] ?? "query";
  }

  #graphql(name: string, variables: Readonly<Record<string, unknown>>): StubAnswer {
    if (name !== "query") return this.#arm(name === "enable", variables);
    const { number } = variables;
    if (typeof number !== "number") {
      const open = [...this.pulls.values()].filter(({ state }) => state === "OPEN");
      return ok({ data: { repository: { pullRequests: page(open.map(pullNode)) } } });
    }
    const defaultBranchRef = { name: this.branch, target: { oid: this.tip } };
    const pullRequest = pullNode(this.pull(number));
    return ok({ data: { repository: { defaultBranchRef, pullRequest } } });
  }

  #arm(on: boolean, { id, head }: Readonly<Record<string, unknown>>): StubAnswer {
    const pull = this.pull(Number(String(id).slice(3)));
    if (on && head !== pull.head) return ok({ errors: [{ message: "Head oid does not match" }] });
    pull.armed = on;
    this.writes.push(`${on ? "arm" : "disarm"} #${String(pull.number)}`);
    return ok({ data: {} });
  }

  #rest(method: string, path: string, url: URL, body: Body): StubAnswer {
    if (method === "GET" && path.startsWith("git/commits/")) {
      const { parent, message } = this.landed.get(path.slice(-40)) ?? { parent: "", message: "" };
      return ok({ message, parents: parent === "" ? [] : [{ sha: parent }] });
    }
    if (path.startsWith("contents/") || path.startsWith("git/")) {
      return this.#audit(method, path, body);
    }
    const [kind = "", first = "", second = ""] = path.split("/");
    if (kind === "pulls" && method === "GET") {
      const ref = url.searchParams.get("head")?.split(":")[1];
      return ok([...this.pulls.values()].filter((pull) => pull.headRef === ref));
    }
    if (kind === "pulls") return this.#pulls(method, Number(first), body);
    if (kind === "issues") return this.#issues(method, Number(first), second, url, body);
    if (kind === "compare") {
      const head = first.split("...")[1];
      const pull = [...this.pulls.values()].find((candidate) => candidate.head === head);
      const status = head === this.tip ? "identical" : pull === undefined ? "diverged" : "ahead";
      return ok({ status, files: pull?.files ?? [] });
    }
    if (kind === "commits") return ok({ statuses: this.statuses.get(first) ?? [] });
    if (kind === "statuses") {
      const { context, state } = body;
      this.statuses.set(first, [{ context: String(context), state: String(state) }]);
      return ok({});
    }
    if (kind === "actions") {
      this.writes.push(`dispatch ${path.split("/")[2] ?? ""}`);
      return ok({ workflow_run_id: 1 });
    }
    return path === "" ? ok({ default_branch: this.branch }) : no(404, `no stub for ${path}`);
  }

  #pulls(method: string, number: number, body: Body): StubAnswer {
    if (method === "POST") {
      const next = this.#number();
      const { title, head } = body;
      const checks = greenChecks();
      this.add(stubPull(next, { title: String(title), headRef: String(head), checks }));
      this.writes.push(`open #${String(next)} from ${String(head)}`);
      return ok({ number: next });
    }
    const pull = this.pull(number);
    if (body.sha !== pull.head) return no(409, "Head branch was modified. Review and try again.");
    if (pull.mergeState === "BLOCKED") return no(405, "Repository rule violations found");
    const { commit_title: title, commit_message: message } = body;
    const words = `${String(title ?? pull.title)}\n\n${String(message ?? "")}`;
    const before = this.tip;
    this.tip = this.onMerge(pull, String(title ?? pull.title), String(message ?? ""));
    if (!this.landed.has(this.tip)) this.landed.set(this.tip, { parent: before, message: words });
    Object.assign(pull, { state: "MERGED", mergeCommit: this.tip, armed: false });
    this.writes.push(`merge #${String(number)} ${String(body.merge_method)}`);
    return ok({ sha: this.tip, merged: true, message: "Pull Request successfully merged" });
  }

  #issues(method: string, number: number, part: string, url: URL, body: Body): StubAnswer {
    if (part === "comments") {
      const comments = this.comments.get(number) ?? [];
      if (method === "GET") return ok(comments.map((text) => written(text)));
      this.comments.set(number, [...comments, String(body.body)]);
      this.writes.push(`comment on #${String(number)}`);
      return ok({});
    }
    if (method === "GET") {
      const label = url.searchParams.get("labels") ?? "";
      const labelled = this.issues.filter(({ labels }) => labels.includes(label));
      return ok(labelled.map((issue) => ({ number: issue.number, ...written(issue.body, issue) })));
    }
    if (method === "PATCH") {
      const issue = this.issues.find((candidate) => candidate.number === number);
      if (issue !== undefined) issue.body = String(body.body);
      this.writes.push(`edit #${String(number)}`);
      return ok({});
    }
    const next = this.#number();
    const labels = body.labels as string[];
    const texts = { title: String(body.title), body: String(body.body) };
    this.issues.push({ number: next, ...texts, labels, bot: true, association: "NONE" });
    this.writes.push(`issue #${String(next)} ${labels.join(",")}`);
    return ok({ number: next });
  }

  #number(): number {
    this.#next += 1;
    return this.#next;
  }

  #audit(method: string, path: string, body: Body): StubAnswer {
    if (path === "git/refs") this.audit ??= new Map();
    if (path.startsWith("git/ref/")) return this.audit === null ? no(404, "Not Found") : ok({});
    if (path.startsWith("git/")) return ok({ sha: stubSha(path) });
    const file = path.slice("contents/".length);
    const text = this.audit?.get(file);
    if (method === "GET") {
      if (text === undefined) return no(404, "Not Found");
      const content = Buffer.from(text).toString("base64");
      return ok({ type: "file", sha: stubSha(text), encoding: "base64", content });
    }
    if (text !== undefined && body.sha !== stubSha(text)) return no(409, "does not match");
    this.audit?.set(file, Buffer.from(String(body.content), "base64").toString("utf8"));
    return ok({ content: {} });
  }
}

const written = (body: string, { bot, association } = { bot: true, association: "NONE" }) => ({
  body,
  author_association: association,
  user: { type: bot ? "Bot" : "User" },
});
