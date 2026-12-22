// GitHub's answers about the clone `scene.ts` builds, for approving in the running cockpit: the
// same pull requests, their evidence at each head from git, and one call that writes, which only
// keeps what it was sent. A test or a drive changes `now` to move the world on under a page.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface Answer {
  readonly status: number;
  readonly json: unknown;
  /** The body in place of `json`: one that is no JSON, or ends early. */
  readonly raw?: string;
}

interface Pull {
  number: number;
  title: string;
  headSha: string;
  headBranch: string;
  base: string;
  draft: boolean;
  createdAt: string;
  author: "human" | "bot" | "unknown";
  files: string[];
  checks: { name: string; conclusion: string | null }[];
  reviews: { state: string; commit: string | null }[];
  ticket: { number: number; author: string } | null;
}

/** A review the stub was sent, and for which pull request. */
export interface SentReview {
  readonly number: number;
  readonly commit_id: string;
  readonly event: string;
  readonly body: string;
}

/** What GitHub knows right now; every field may be changed between two calls. */
export interface Now {
  readonly pulls: Pull[];
  /** Who the token belongs to; `type` is `User` for a person. */
  viewer: { id: number; type: string };
  /** The account id of every pull request's author. */
  author: number;
  /** The text of a file on the default branch, in place of the clone's. */
  readonly files: Record<string, string>;
  /** The commit of `main`, when it is another than the clone's. */
  main: string | null;
  /**
   * How the call that creates a review ends. All but `refused` create it: `lost` gives no answer,
   * `cut` one that ends early, `page` one that is no JSON, `bare` one without the review's address.
   */
  creates: "yes" | "refused" | "lost" | "cut" | "page" | "bare" | "broken";
  readonly sent: SentReview[];
  /** Runs right before the pull request is looked at for the last time. */
  beforeLast: () => void;
  /** Runs once a review was kept; its answer waits for what this returns. */
  onReview: () => Promise<void>;
}

/** The reviewer's account in the stub. */
export const REVIEWER = 4001;
export const AUTHOR = 4002;

const list = (nodes: readonly object[]) => ({
  pageInfo: { hasNextPage: false, endCursor: null },
  nodes,
});

const ACTORS = {
  human: { __typename: "User", login: "linus-login" },
  bot: { __typename: "Bot", login: "widget-agent-login" },
  unknown: null,
};

const nodeOf = (pull: Pull) => ({
  number: pull.number,
  title: pull.title,
  headRefOid: pull.headSha,
  headRefName: pull.headBranch,
  baseRefName: pull.base,
  isDraft: pull.draft,
  createdAt: pull.createdAt,
  author: ACTORS[pull.author],
  autoMergeRequest: null,
  files: list(pull.files.map((path) => ({ path, changeType: "MODIFIED" }))),
  reviews: list(
    pull.reviews.map(({ state, commit }, i) => ({
      state,
      commit: commit === null ? null : { oid: commit },
      author: { __typename: "User", login: `person-${String(i)}-login` },
    })),
  ),
  threads: list([]),
  comments: list([]),
  commits: {
    nodes: [
      {
        commit: {
          oid: pull.headSha,
          statusCheckRollup: {
            contexts: list(
              pull.checks.map(({ name, conclusion }) => ({
                __typename: "CheckRun",
                name,
                conclusion: conclusion?.toUpperCase() ?? null,
                title: null,
              })),
            ),
          },
        },
      },
    ],
  },
});

const ok = (json: unknown): Answer => ({ status: 200, json });
const MISSING: Answer = { status: 404, json: { message: "Not Found" } };
const REPO = "/repos/acme/widgets";
const URL = "https://github.com/acme/widgets";

const file = (text: string) =>
  ok({ type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") });

/** GitHub as the clone in `dir` saw it, with its state in `now`. */
export function liveGithub(dir: string) {
  const open = JSON.parse(readFileSync(join(dir, ".aletha/.cache/cockpit/open.json"), "utf8")) as {
    pulls: Pull[];
  };
  const now: Now = {
    pulls: open.pulls,
    viewer: { id: REVIEWER, type: "User" },
    author: AUTHOR,
    files: {},
    main: null,
    creates: "yes",
    sent: [],
    beforeLast: () => undefined,
    onReview: () => Promise.resolve(),
  };

  /** What git holds at `<ref>:<path>`; null when nothing is there. */
  const show = (...args: string[]): string | null => {
    try {
      return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: "pipe" });
    } catch {
      return null;
    }
  };

  function contents(path: string, ref: string): Answer {
    if (ref === "main") {
      const text = now.files[path] ?? show("show", `refs/remotes/origin/main:${path}`);
      return text === null ? MISSING : file(text);
    }
    if (path.endsWith(".json")) {
      const text = show("show", `${ref}:${path}`);
      return text === null ? MISSING : file(text);
    }
    const names = show("ls-tree", "--name-only", ref, `${path}/`)?.trim() ?? "";
    if (names === "") return MISSING;
    return ok(names.split("\n").map((name) => ({ name: name.split("/").at(-1), type: "file" })));
  }

  function graphql(body: string): Answer {
    const { variables } = JSON.parse(body) as { variables: { number?: number } };
    const repository = { url: URL, defaultBranchRef: { name: "main" } };
    if (variables.number === undefined) {
      const pullRequests = list(now.pulls.map(nodeOf));
      return ok({ data: { repository: { ...repository, pullRequests } } });
    }
    const pull = now.pulls.find(({ number }) => number === variables.number);
    if (pull === undefined) {
      return ok({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a PullRequest" }] });
    }
    return ok({ data: { repository: { ...repository, pullRequest: nodeOf(pull) } } });
  }

  function onePull(number: number): Answer {
    now.beforeLast();
    const pull = now.pulls.find((candidate) => candidate.number === number);
    if (pull === undefined) return MISSING;
    const { headSha, base, draft } = pull;
    const user = { id: now.author };
    return ok({ state: "open", draft, head: { sha: headSha }, base: { ref: base }, user });
  }

  function review(number: number, body: string): Answer | null {
    if (now.creates === "refused") {
      return { status: 422, json: { message: "Review cannot be submitted" } };
    }
    const sent = { number, ...(JSON.parse(body) as Omit<SentReview, "number">) };
    now.sent.push(sent);
    const pull = now.pulls.find((candidate) => candidate.number === number);
    const state = sent.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED";
    pull?.reviews.push({ state, commit: sent.commit_id });
    if (now.creates === "lost") return null;
    if (now.creates === "cut") return { ...ok(null), raw: '{"html_url": "https://git' };
    if (now.creates === "page") return { ...ok(null), raw: "<html>please wait</html>" };
    if (now.creates === "bare") return ok({ id: 1 });
    if (now.creates === "broken") return { status: 502, json: { message: "Bad gateway" } };
    return ok({
      html_url: `${URL}/pull/${String(number)}#pullrequestreview-${String(9000 + number)}`,
    });
  }

  /** The answer to one request; `path` is the path with its query. Null: the connection breaks. */
  function answer(method: string, path: string, body: string): Answer | null {
    const url = path.split("?")[0] ?? "";
    if (method === "POST" && url === "/graphql") return graphql(body);
    const reviewed = /^\/repos\/acme\/widgets\/pulls\/(\d+)\/reviews$/.exec(url)?.[1];
    if (method === "POST") return reviewed === undefined ? MISSING : review(Number(reviewed), body);
    if (url === "/user") return ok({ login: "reviewer-login", ...now.viewer });
    if (url === `${REPO}/rules/branches/main`) return ok([]);
    if (url === `${REPO}/git/ref/heads/main`) {
      const sha = now.main ?? show("rev-parse", "refs/remotes/origin/main")?.trim();
      return ok({ ref: "refs/heads/main", object: { type: "commit", sha } });
    }
    if (url === `${REPO}/branches/main`) {
      return ok({ protection: { required_status_checks: { contexts: ["gate"] } } });
    }
    if (url.startsWith(`${REPO}/issues/`)) {
      return ok({ author_association: "MEMBER", user: { login: "ada-login", type: "User" } });
    }
    const pull = /^\/repos\/acme\/widgets\/pulls\/(\d+)$/.exec(url)?.[1];
    if (pull !== undefined) return onePull(Number(pull));
    const content = new RegExp(`^${REPO}/contents/(.+)$`).exec(url)?.[1];
    const ref = /[?&]ref=([^&]+)/.exec(path)?.[1] ?? "main";
    return content === undefined ? MISSING : contents(content, ref);
  }
  return { now, answer };
}
