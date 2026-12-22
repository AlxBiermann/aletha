# Cockpit: data and pages

What a reviewer needs to judge a pull request without its diff (PRD K-1, K-3): five commands of
`aletha cockpit`. One goes online, the others read files and git objects. None of them opens a
port, signs in or approves: that is [`cockpit serve`](cockpit.md), which shows the same pages.

| Command          | Reads                                       | Writes                                            |
| ---------------- | ------------------------------------------- | ------------------------------------------------- |
| `cockpit fetch`  | the GitHub API                              | `.aletha/.cache/cockpit/open.json`                |
| `cockpit queue`  | that file, the clone's heads                | nothing                                           |
| `cockpit review` | the same, the metrics snapshot, media files | `queue.html`, `pull-<n>.html` in `--out`          |
| `cockpit page`   | git history, the metrics snapshot           | one HTML file (`--out`)                           |
| `cockpit sample` | git history, the metrics snapshot           | nothing; `record` appends `.aletha/samples.jsonl` |

Everything a pull request wrote is untrusted: titles, paths, branch and check names, and every file
of its evidence folder. It is shown, never followed.

## Snapshot of the open pull requests

`aletha cockpit fetch [--repo <owner/name>] [--out <file>] [--api-url <url>] [--max-calls <n>]`
(`packages/cli/src/cockpit/fetch.ts`; schema `packages/core/src/cockpit-snapshot.ts`, mapping
`cockpit-snapshot-api.ts`). Token, redirects, retries, call budget and the write through a temp
file are those of [`metrics fetch`](metrics-github-snapshot.md), through the same client.

- **Schema 1, strict.** `repo`, `url` (the repository's page: every link starts with it),
  `defaultBranch`, `fetchedAt`, `required` (per base branch the names of the checks GitHub requires,
  and whether it showed them all), `pulls` by number: `number`, `title`, `headSha`, `headBranch`,
  `base`, `draft`, `createdAt`, `author` (`human`, `bot`, `unknown`), `files`, `renamed` (those of
  `files` whose old name GitHub does not give), `checks` (`name`, `conclusion`, null while it runs,
  and `counts` for `aletha/*`), `reviews` (`state`, `commit`), `unresolvedThreads`, `autoMerge`,
  `evidencePage`, `ticket` (`number`, `author`), `evidence`.
- **Not in it:** body, comments, diffs, source, logins. Comment bodies, logins and the titles of
  `aletha/*` check runs are requested to find one link, to tell kinds apart and to read two
  numbers, and dropped in the mapping. The title is one line of at most 200 characters without
  control or direction characters.
- **Reviews** are the latest opinion per person with write access who is not the author
  (`latestOpinionatedReviews(writersOnly: true)`), so an approval by anyone else counts nowhere.
- **Evidence page:** only from a comment of `github-actions[bot]` with the marker
  `<!-- aletha:evidence-page -->`, only an Actions artifact of this repository, only when the
  comment names this head.
- **Required checks** per base branch come from its rulesets and its classic protection. A workflow a
  ruleset requires is left out: the rule names a file, and no check run says which file it is from.
- **Ticket:** the number after `branchPrefix` of the default branch's policy, as the clone last
  fetched it. Its author is `member` (owner, member or collaborator), `app`, `stranger` or
  `unknown`.
- **Evidence** at the head, through the contents API: the folder's listing and `evidence.json`,
  parsed with `parseEvidenceBundle`. `valid` keeps per proof its id, exit codes, change key and
  number of screenshots and videos; `invalid` keeps the first problem; `none`. No other file is
  requested.
- **All or nothing.** A rate limit, the call budget, or a head that moves between two pages of one
  pull request writes nothing and leaves the older file: a part of a queue hides what is missing.

## Review queue

`reviewQueue({ open, policy, on, heads, emptyGroups })` (`packages/core/src/review-queue.ts`, pure) is the one
rule; `cockpit queue`, the pages and the server's check before an approval all ask it.

- **Who waits:** a pull request with a reason. A protected path; a path outside `agentPaths`; a level
  below 3 (nothing merges by itself: `autoMerge` is off, and the level confirmed or put in force by
  an override on the day `on`); a path that never merges by itself; a ticket a stranger or an unknown account wrote; a requested change
  that a newer head answered, or that is open at this head. An approval settles the first five for
  the head it was given for and no other. A requested change stays until its reviewer takes it
  back. A draft is not in the queue, and one without a reason merges by itself.
- **The policy** is the one on `origin/<default branch>` as the clone last fetched it, never the
  work tree's: a reviewer may have the pull request checked out that changes the protected paths.
- **`heads`:** what the clone says about each head it holds (`judgeHead` in `cockpit-head.ts`):
  the changed paths with both names of a rename, each proof against its transcript, its pattern and
  the change key of that commit, each frozen criterion without a proof, the independent review.
  Read from git objects; nothing is checked out or run. A pattern is a pull request's regular
  expression, so the bounded matcher of the evidence audit evaluates it.
- **On evidence alone** (`onEvidenceAlone`): nothing is `missing`. Missing is
  - no, invalid, red, incomplete or stale evidence. Incomplete is a frozen criterion without a proof,
    and a `criteria.json` that is missing, edited (its hash is checked) or malformed: the rules are
    those of `aletha task start`;
  - a file of the bundle that is there and cannot be read: never the same as absent;
  - an independent review that asks for changes or read another change. A repository without such
    reviews has no record, which is no gap;
  - a head this clone does not hold, with the `git fetch` that brings it, or one it cannot compare,
    with the reason (no shared history with the base). The other pull requests stay as they are;
  - a check that is red or not finished, one that is neutral, and every expected check that did not run
    or was skipped (`cockpit-checks.ts`). Expected are `aletha/guardrails`, `aletha/evidence`,
    `aletha/feature-map` and what the base requires. A skipped job nobody expects is no gap;
  - a group no row of the default branch's `.aletha/gate.json` is in, whatever it reports: nothing
    judged it, and an unproven group never counts as satisfied. The line names the group and
    what to change in that file (`emptyGroupFix`), since no pull request in the queue can repair it;
  - required checks GitHub did not show to the token;
  - a path of `neverAutomaticFiles`, and a change requested at this head.
- **`neverAutomaticFiles`** is the policy's protected paths and what `NEVER_AUTO_MERGE` names in every
  repository ([Factory](factory.md#the-merge-decision)): migrations, auth, deploy, infrastructure and
  more, which no policy can shorten.
- **Order:** what holds up the main line (a branch of GitHub's Revert button into the default
  branch, or one other open pull requests are based on), then what a reviewer can take, then what
  waits for its author (a requested change, a red check the base expects, broken evidence); within
  each the oldest first, then the lowest number. A draft on top of a branch does not count. An author
  can still name a branch like a revert to come first: the order is a convenience, no judgement.

## Post-merge sample

`aletha cockpit sample [--on <date>] [--size <n>] [--window <days>] [--github <file>] [--ref <ref>]`
draws merged changes for a second look (`packages/core/src/sample-draw.ts`, pure).

- **Eligible:** first-parent commits merged in the `--window` (7) whole UTC days before `--on`
  that nobody who may write approved at the merged head before the merge, on the diff or on the
  evidence, and nobody had reviewed before that day. The approvals come from the `metrics fetch`
  snapshot, which must cover the days; a change it says nothing about is left out and counted. An
  approval by an account without write access, or of an older head, does not take a change out
  (#1259): a second account of the author could give it. A snapshot written before `metrics fetch`
  stored both facts leaves such a change out as unknown; fetch it again.
- **Draw:** ordered by sha256 of `<date>:<commit>`, so every change has the same chance and nobody
  picks. Only past days and outcomes from before `--on` count, so with one
  snapshot the list of a day never changes. A later fetch can change it: whether a reviewer may write
  is as of the fetch. So record with the snapshot the sample was drawn from.
  [`orderPostMergeSample`](metrics.md#post-merge-sample-order-k-3) then orders the sample, which
  without audit scores is the draw.
- **`sample record <commit> --outcome ok|finding [--note "<sentence>"]`** appends one line to
  `.aletha/samples.jsonl`: `schema`, `commit`, `drawn`, `reviewed`, `outcome`. It draws the day
  again and refuses a commit that is not in it, so pass the options the sample was drawn with. A
  second outcome is refused. The note is not stored: a finding prints the `aletha correct add` line
  with the commit as its source.
- **`--status`:** drawn is reviewed plus the day's open ones; the share is findings over reviewed.
  No level criterion reads it.

## Pages

Pure code in core renders each page as one HTML file without script. The look is that of
`docs/site/`: a black band with the verdict, square lamps, green for proven and red for broken.

- **Overview** (`renderCockpitOverview`): the levels and the K-2 numbers
  ([maturity levels](maturity-levels.md#the-overview-page)).
- **Queue** (`renderReviewQueue`): the items in the queue's order, then the day's open samples.
- **Evidence view** (`renderEvidenceView`): what is missing, or else the way to decide; the author's
  summary; each frozen criterion with its proof, broken ones first; the independent review; the
  checks; the changed paths and who decides about them; links to the diff, the ticket and CI's
  evidence page. It holds no diff.
- **Media** are embedded only from a checkout that has exactly this head checked out (this one, or
  `--media <checkout>`), through the checks of `aletha evidence page`: the files are git-ignored,
  and another branch may have written the same name.
- **Escaping:** the `html` template in `cockpit-html.ts` escapes every value that is not markup
  already and shows control and direction characters as `\u{…}`. `link` makes a link only of an
  address the cockpit built.
- **Policy of a page:** `default-src 'none'`, the one style sheet by its hash, `data:` media where
  there are any, no form, no base. A changed style sheet needs a new `COCKPIT_STYLE_HASH`; the test
  in `packages/cli/src/cockpit/page.test.ts` prints it.
- **WCAG 2.1 AA by construction:** landmarks, one `h1`, headings in order, a scope on every table
  header, a skip link, visible focus, words next to every colour, lamps and lines hidden from
  assistive technology with the same facts as text, no scrolling in two directions at 320 pixels.
  `COCKPIT_COLOURS` is the only place with colours, and a test computes the contrast of each. The
  check on the running cockpit is in [Cockpit](cockpit.md#accessibility).

## What the server adds

`aletha cockpit serve` ([Cockpit](cockpit.md)) shows these pages from the same functions:

- **State:** `readOpenState` and `queueOf` in `packages/cli/src/cockpit/repository.ts`, read anew for
  every page. What it found out about a head is kept while the process runs (`HeadMemo`), because a
  commit never changes; an approval does not use it.
- **Links:** each renderer takes `CockpitLinks`, so routes below the session's path replace file names.
- **Media:** a `MediaView` with `needs: "served"`: the address is `media/<pull>-<head>/<index>`, never a
  path of the bundle, and answers byte ranges, which Safari asks for before it plays a video.
- **Forms:** `renderEvidenceView` takes a `decision`, the forms as `Html`
  (`packages/core/src/cockpit-forms.ts`). They stand in place of the link to GitHub only while
  `onEvidenceAlone` holds. `renderReviewQueue` takes the sample's form, and queue and overview take the
  button that fetches again.
- **Policy:** `SERVED_CSP` admits the page's own origin for media and forms, still no script. It is sent
  as a header with `frame-ancestors 'none'`, which a `meta` element cannot carry. The referrer policy is
  `same-origin`, see the threats in [Cockpit](cockpit.md#threats-of-a-loopback-server).
