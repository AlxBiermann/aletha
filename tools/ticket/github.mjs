// GitHub and git access for `tools/ticket.mjs`: `Refusal`, the `gh`/`git` wrappers, issues,
// blockers, related lookups, and the ticket's pull request.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bypassActors, rulesetIds } from "../lib/ruleset.mjs";
import { run } from "../lib/sh.mjs";
import { mergePrBody, prNeedsEdit } from "./body.mjs";
import { withoutSkips } from "./skip-ci.mjs";
import { overlapAuthors } from "./summary.mjs";

const ISSUE_FIELDS = "number,title,body,state,url,labels,author,createdAt";
/** Open issues `openIssueBodies` reads at most; it refuses rather than read a truncated list. */
const BODIES_LIMIT = 1000;

/** A refusal names its cause (message) and the next step; the CLI prints both. */
export class Refusal extends Error {
  constructor(cause, next) {
    super(cause);
    this.next = next;
  }
}

export function tail(text, n) {
  return text.trimEnd().split("\n").slice(-n).join("\n");
}

export function withTempFile(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), "aletha-ticket-"));
  try {
    const file = join(dir, "body.md");
    writeFileSync(file, content);
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The identity of the calls below (#125): null acts as the ambient login, exactly as before; an
// actor (`tools/ticket/actor.mjs`) puts the App's token into the child environment of each call
// that acts as the App. `useActor(provider)` sets it; the provider runs on the first call.
let actorProvider = () => null;
let actor;

export function useActor(provider) {
  actorProvider = provider;
  actor = undefined;
}

/** The actor of this process, or null when the calls act as the ambient (shared) login. */
export function actingAs() {
  actor ??= actorProvider();
  return actor;
}

/**
 * What a git subcommand of the ticket tools does on GitHub's side: `remote` calls reach it, `commit`
 * calls write a commit. Every other subcommand is local and runs as before under any identity.
 */
const GIT_ROLES = new Map([
  ["fetch", "remote"],
  ["pull", "remote"],
  ["push", "remote"],
  ["commit", "commit"],
  ["merge", "commit"],
]);

/**
 * Runs git. Under an actor, a remote call (fetch, pull, push) carries its header and a commit
 * (commit, merge) names its bot user; a remote call the App lacks the permission for refuses,
 * naming it. Without an actor, or for any other subcommand, git runs as before.
 */
export function git(args) {
  const role = GIT_ROLES.get(args[0]);
  const acting = role === undefined ? null : actingAs();
  if (acting === null) return run("git", args);
  const remote = role === "remote";
  const env = remote ? acting.gitEnv(args) : acting.commitEnv();
  const result = run("git", args, { env, replaceEnv: true });
  const denied = remote ? acting.gitDenied(args, result) : null;
  if (denied) throw denied;
  return result;
}

/** Runs git; refuses on failure with its output, returns stdout only (stderr is never data). */
export function gitOk(args, next = "fix the cause shown above, then run the command again") {
  const result = git(args);
  if (result.code !== 0) {
    throw new Refusal(`git ${args.join(" ")} failed:\n${tail(result.out, 20)}`, next);
  }
  return result.stdout;
}

/** A `gh pr merge` call GitHub refused: the PR stays open, nothing merged or armed (#188). */
export class MergeRefusal extends Refusal {}

/**
 * A refusal that leaves the PR as it is (`shipPlan`'s `keepArmed`): auto-merge stays armed when
 * this `ship` armed it, and the ticket In review. The catch-up limit (#157); a read that failed
 * until its deadline without an answer (#190).
 */
export class ArmedRefusal extends Refusal {}

/**
 * The App's installation token could not be minted for a call (`tools/ticket/actor.mjs`).
 * `transient`: the mint got no answer (a network error, a 5xx, no answer from the token worker),
 * so the next try may succeed; false when GitHub or the config refused it (#220).
 */
export class MintRefusal extends Refusal {
  constructor(cause, next, transient) {
    super(cause, next);
    this.transient = transient;
  }
}

/** Where a refusal under the App points for the App's own state (not the ambient login's). */
export const APP_CHECK =
  "node tools/identity/app-token.mjs check shows whether the App can act (owner checklist on #29)";

/**
 * `gh pr merge <pr> <flags…>` with no author address: GitHub authors a squash commit as the PR's
 * opener and accepts an address only if the acting account verified it, which a bot cannot (#188).
 * Any failure is a `MergeRefusal` whose next step names the PR's state and, under an actor,
 * `APP_CHECK` instead of the ambient login's `gh auth status`.
 */
export function mergePr(repo, pr, flags) {
  const args = ["pr", "merge", String(pr), "-R", repo, ...flags];
  const state = `PR #${pr} is open and ${flags.includes("--auto") ? "auto-merge is not armed" : "not merged"}`;
  let result;
  try {
    result = gh(args);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    // A denied or rejected App call (`ghDenied`) or a failed mint; the mint's step names APP_CHECK.
    const check = error.next.includes(APP_CHECK) ? "" : `; ${APP_CHECK}`;
    throw new MergeRefusal(error.message, `${state}; ${error.next}${check}`);
  }
  if (result.code === 0) return result.stdout;
  const check =
    actingAs() === null
      ? "check `gh auth status` and the message above"
      : `${APP_CHECK}; fix the cause GitHub names above`;
  throw new MergeRefusal(
    `gh ${args.join(" ")} failed:\n${tail(result.out, 20)}`,
    `${state}; ${check}, then ship again`,
  );
}

const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };

/**
 * Runs gh as the actor (its token in `GH_TOKEN`, no other token variable), or as the ambient login
 * without one or with `opts.ambient` (the tracker's calls). A call the App lacks the permission
 * for refuses, naming it; it is never repeated as the ambient login.
 */
export function gh(args, opts = {}) {
  const { ambient = false, ...rest } = opts;
  const acting = ambient ? null : actingAs();
  if (acting === null) return run("gh", args, { ...rest, env: GH_ENV });
  const env = { ...acting.ghEnv(args), ...GH_ENV };
  const result = run("gh", args, { ...rest, env, replaceEnv: true });
  const denied = acting.ghDenied(args, result);
  if (denied) throw denied;
  return result;
}

/**
 * `gh` for a read in one of `ship`'s wait loops (#220): a mint that failed on a transient cause
 * is a failed call (exit 1, the refusal's message as stderr), which the loop reads again within
 * its deadline (#190) and which never counts as an answer. Every other refusal throws as `gh`'s.
 */
export function ghRead(args, opts = {}) {
  try {
    return gh(args, opts);
  } catch (error) {
    if (!(error instanceof MintRefusal) || !error.transient) throw error;
    return { code: 1, stdout: "", stderr: error.message, out: error.message };
  }
}

/** Runs gh; refuses on failure with its output, returns stdout only (stderr is never data). */
export function ghOk(args, opts = {}) {
  const result = gh(args, opts);
  if (result.code !== 0) {
    throw new Refusal(
      `gh ${args.join(" ")} failed:\n${tail(result.out, 20)}`,
      "check `gh auth status` and the message above, then run the command again",
    );
  }
  return result.stdout;
}

/** The stdout `out` of `gh <args>` as JSON; refuses, naming the call, when it is not JSON. */
export function parseGhJson(args, out) {
  try {
    return JSON.parse(out);
  } catch {
    throw new Refusal(
      `gh ${args.join(" ")} returned output that is not JSON:\n${tail(out, 20)}`,
      "check `gh --version` and the message above, then run the command again",
    );
  }
}

export function ghJson(args, opts = {}) {
  return parseGhJson(args, ghOk(args, opts));
}

/** The tracker's `gh` (the project board): always the ambient login, see `identityLines`. */
export const ambientGh = (args, opts = {}) => gh(args, { ...opts, ambient: true });
export const ambientGhOk = (args) => ghOk(args, { ambient: true });
export const ambientGhJson = (args) => ghJson(args, { ambient: true });

/**
 * Issue `n` of `repo`; `comments` adds its comments (oldest first). Their authors carry no bot
 * flag (an App's bot shows as its plain slug, a login any user may register): to trust a comment
 * by its author, read it through `issueComments`.
 */
export function fetchIssue(repo, n, { comments = false } = {}) {
  const fields = comments ? `${ISSUE_FIELDS},comments` : ISSUE_FIELDS;
  return ghJson(["issue", "view", String(n), "-R", repo, "--json", fields]);
}

/**
 * The comments of issue `n` of `repo`, oldest first, as REST names their authors:
 * `{ user: { login, type }, body }`, an App's bot `<slug>[bot]` with `type` `Bot`, a login no user
 * account can have. `gh issue view --json comments` names the App's bot `<slug>` without a bot
 * flag, a login any user may register.
 */
export function issueComments(repo, n) {
  const jq = ".[] | {user: {login: .user.login, type: .user.type}, body}";
  const args = ["api", "--paginate", `repos/${repo}/issues/${n}/comments?per_page=100`, "--jq", jq];
  return ghOk(args)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseGhJson(args, line));
}

/**
 * Every open issue of `repo` as a map number → `{ number, title, state, body, author }`, in one
 * call (`next` and `start` read the Scopes of the tickets in flight from it, `next` the authors of
 * the Ready ones); refuses at `BODIES_LIMIT`, as the label tracker does.
 */
export function openIssueBodies(repo) {
  const fields = "number,title,state,body,author";
  const args = ["issue", "list", "-R", repo, "--state", "open", "--json", fields];
  const list = ghJson([...args, "--limit", String(BODIES_LIMIT)]);
  if (list.length >= BODIES_LIMIT) {
    throw new Refusal(
      `${repo} has ${BODIES_LIMIT} or more open issues; next and start read at most ${BODIES_LIMIT - 1}`,
      "close stale issues",
    );
  }
  return new Map(list.map((issue) => [issue.number, issue]));
}

export function hasLabel(issue, name) {
  return (issue.labels ?? []).some((label) => label.name === name);
}

export function openIssues(repo, label, fields = "number,title") {
  const list = ghJson([
    "issue",
    "list",
    "-R",
    repo,
    "--label",
    label,
    "--state",
    "open",
    "--json",
    fields,
    "--limit",
    "200",
  ]);
  return list.sort((a, b) => a.number - b.number);
}

/**
 * The state lookup of blockers the tracker items do not hold (`blockerStates`): one
 * `gh issue view <n> --json state` per number, remembered for the life of the lookup.
 */
export function blockerLookup(repo) {
  const states = new Map();
  return (n) => {
    if (!states.has(n)) {
      states.set(n, ghJson(["issue", "view", String(n), "-R", repo, "--json", "state"]).state);
    }
    return states.get(n);
  };
}

/**
 * Fetched state of each `## Related` reference, with its `author` as `gh` JSON names it; a failed
 * lookup is reported, never refused.
 */
export function fetchRelated(board, refs) {
  return refs.map((ref) => {
    try {
      const issue = ghJson([
        "issue",
        "view",
        String(ref.number),
        "-R",
        board.repo,
        "--json",
        "title,author,state,closedByPullRequestsReferences",
      ]);
      const mergedPrUrl = firstMergedPr(issue);
      const status = board.item(ref.number)?.status ?? null;
      const { title, author, state } = issue;
      return { ...ref, title, author, state, status, mergedPrUrl };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return { ...ref, error: tail(error.message, 1) };
    }
  });
}

/**
 * The URL of the first of a closed issue's closing PRs that merged, or null (an open issue, or
 * none merged); PRs after the first merged one are not looked up.
 */
function firstMergedPr(issue) {
  if (issue.state !== "CLOSED") return null;
  const prs = issue.closedByPullRequestsReferences ?? [];
  const merged = prs.find(
    (pr) => ghJson(["pr", "view", pr.url, "--json", "state"]).state === "MERGED",
  );
  return merged?.url ?? null;
}

/** `JSON.parse(text)`, or undefined when `text` is not JSON; any other failure is thrown. */
export function parseJsonOrUndefined(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/**
 * The login of `issue`'s author (`author` in `gh` JSON, `user` in REST) in REST's spelling, or null
 * without one: `gh` JSON names an App's bot `{ is_bot: true, login: "app/<slug>" }`, REST
 * `<slug>[bot]`, a login no user can have.
 */
export function authorLogin(issue) {
  const author = issue.author ?? issue.user ?? null;
  const login = author?.login;
  if (typeof login !== "string") return null;
  return author.is_bot === true && login.startsWith("app/") ? `${login.slice(4)}[bot]` : login;
}

/**
 * Whether `issue`'s author has one of `logins` (`overlapAuthors`: the code owner and the acting
 * identity), compared without case; `<slug>[bot]` matches `gh` JSON's App spelling too. A missing
 * author is untrusted: a label anyone set counts for nothing, the author decides.
 */
export function trustedAuthor(issue, logins) {
  const login = authorLogin(issue)?.toLowerCase();
  return login !== undefined && logins.some((trusted) => trusted.toLowerCase() === login);
}

/**
 * The author of ticket `n` (`issue` as `gh issue view --json author` reads it) as `shipPlan`
 * takes it: trusted when it is `codeOwner` or the identity `ship` acts as (`trustedAuthor` over
 * `overlapAuthors` of `facts` and `whoami`, the set `next` and `start` trust, #735). Pure.
 */
export function ticketAuthor({ n, issue, facts, codeOwner, whoami }) {
  const trusted = trustedAuthor(issue, overlapAuthors(facts, codeOwner, whoami));
  return { number: n, login: authorLogin(issue), trusted };
}

/**
 * Whether `issue` is a `main-red` ticket CI filed: it has the label and its author is the Actions
 * bot (`authorLogin` `github-actions[bot]`). A label anyone set counts for nothing.
 */
export function trustedMainRed(issue) {
  return hasLabel(issue, "main-red") && authorLogin(issue) === "github-actions[bot]";
}

/** The login the ambient `gh` acts as (the shared identity), or null when it cannot be read. */
export function ambientLogin() {
  const result = gh(["api", "user", "--jq", ".login"]);
  return result.code === 0 ? result.stdout.trim() || null : null;
}

/** Paths from `git status --porcelain=v1 -z` (both sides of renames and copies). */
export function parsePorcelainZ(out) {
  const parts = out.split("\0");
  const paths = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") paths.push(parts[++i]);
  }
  return paths;
}

/** The open PRs of `policy`'s repo as `{ number, url, headRefName }`. */
function openPrs(policy) {
  const fields = "number,url,headRefName";
  const args = ["pr", "list", "-R", policy.board.repo, "--state", "open", "--json", fields];
  return ghJson([...args, "--limit", "200"]);
}

/** The PR of `prs` from one of ticket `n`'s branches (`{ number, url }`), or null. */
function prOfTicket(prs, policy, n) {
  const prefix = `${policy.branchPrefix}${n}-`;
  const pr = prs.find((candidate) => candidate.headRefName.startsWith(prefix));
  return pr ? { number: pr.number, url: pr.url } : null;
}

/** The open PR from one of the ticket's branches (`{ number, url }`), or null. */
export function ticketPr(policy, n) {
  return prOfTicket(openPrs(policy), policy, n);
}

/**
 * A lookup ticket number → URL of its open PR (null: none) that reads the open PRs once, on its
 * first use.
 */
export function ticketPrUrls(policy) {
  let prs = null;
  return (n) => {
    prs ??= openPrs(policy);
    return prOfTicket(prs, policy, n)?.url ?? null;
  };
}

/**
 * Buckets (`pass`, `fail`, `pending`, …) of the PR's checks, only the required ones with
 * `required`; empty when none are reported.
 */
export function checkBuckets(repo, pr, required) {
  const args = ["pr", "checks", String(pr), "-R", repo, "--json", "name,bucket"];
  if (required) args.push("--required");
  const result = gh(args);
  if (result.code !== 0 && /no (required )?checks reported/i.test(result.out)) return [];
  const checks = result.code === 0 ? parseJsonOrUndefined(result.stdout) : undefined;
  // Output that is not JSON, not a list, or lists a null check is refused below with gh's output.
  if (Array.isArray(checks) && !checks.includes(null)) return checks.map((check) => check.bucket);
  throw new Refusal(
    `gh ${args.join(" ")} failed or returned no JSON:\n${tail(result.out, 20)}`,
    "check `gh auth status` and the message above, then run the command again",
  );
}

/** Open pull request from `branch` (`{ number, url, title, body, author: { login } }`), or null. */
export function openPr(repo, branch) {
  const prs = ghJson([
    "pr",
    "list",
    "-R",
    repo,
    "--head",
    branch,
    "--state",
    "open",
    "--json",
    "number,url,title,body,author",
    "--limit",
    "1",
  ]);
  return prs[0] ?? null;
}

/**
 * The live rules of `branch` and, with `bypassActors` (default), the bypass actors of the
 * rulesets they come from, through REST (`gh api`, no GraphQL); without it `bypassActors` is null
 * and no ruleset is fetched (`rulesetVerdict`: the App cannot see them). Throws when a call fails
 * or a ruleset hides its bypass actors (the token lacks write access to it).
 */
export function readLiveRuleset(repo, branch, { bypassActors: withActors = true } = {}) {
  const rules = ghJson(["api", `repos/${repo}/rules/branches/${branch}?per_page=100`]);
  if (!withActors) return { rules, bypassActors: null };
  const rulesets = rulesetIds(rules).map((id) => ghJson(["api", `repos/${repo}/rulesets/${id}`]));
  return { rules, bypassActors: bypassActors(rulesets) };
}

/**
 * Creates the PR or updates its title and body; hand-added body sections are kept. An open PR whose
 * title and body would not change is left alone (`prNeedsEdit`).
 */
export function upsertPr(repo, branch, generatedTitle, generatedBody) {
  const existing = openPr(repo, branch);
  const title = withoutSkips(generatedTitle);
  const merged = existing ? mergePrBody(existing.body, generatedBody) : generatedBody;
  // Both become the squash commit's message, where a skip instruction would silence main's CI.
  const body = withoutSkips(merged);
  if (existing && !prNeedsEdit(existing, title, body)) return existing;
  return withTempFile(body, (bodyFile) => {
    if (existing) {
      ghOk([
        "pr",
        "edit",
        String(existing.number),
        "-R",
        repo,
        "--title",
        title,
        "--body-file",
        bodyFile,
      ]);
      return existing;
    }
    const out = ghOk([
      "pr",
      "create",
      "-R",
      repo,
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      title,
      "--body-file",
      bodyFile,
    ]);
    const match = /(https:\/\/\S+\/pull\/(\d+))/.exec(out);
    if (!match) {
      throw new Refusal(
        `gh pr create printed no PR URL:\n${tail(out, 20)}`,
        `inspect gh pr list -R ${repo} --head ${branch}, then ship again`,
      );
    }
    return { number: Number(match[2]), url: match[1] };
  });
}
