# Cockpit

`aletha cockpit serve` and an approval given in it (PRD K-1, K-3). The data, the queue's rule and the
pages have their own page: [Cockpit data and pages](cockpit-pages.md).

Decided by the owner on 2026-12-21: the cockpit runs on the reviewer's machine, bound to loopback,
with the reviewer's own token for GitHub from the environment. No hosting, no account. The only traffic
that leaves the machine is the reviewer's own calls to GitHub.

## Starting it

`aletha cockpit serve [--port <port>] [--api-url <url>] [--media <checkout>…]` in a checkout
(`packages/cli/src/cockpit/serve.ts`) prints one address and serves until Ctrl-C, with exit 0.

- **The address** holds a random key that opens the session in the first browser that asks for it and is
  spent then. A second browser, or the same one with its cookies deleted, needs a new start.
- **`--port`** is a number from 1024 to 65535; without it the system gives a free one.
- **Without a token** the pages are shown and nothing can be fetched, approved or sent back.
- **Five pages:** the queue, one evidence view per pull request, the overview, and the outcome of each
  form. Each names the time of its snapshot; the queue and the overview have a button that fetches
  theirs again (`cockpit fetch`, and `metrics fetch` over the last 60 days).
- **Forms are worked on one after the other.** Each answers with a redirect to its outcome, so a reload
  sends nothing twice.

## What it reads

- **Snapshots the CLI wrote:** the open pull requests (`aletha cockpit fetch`) and the merged ones
  (`aletha metrics fetch`), both under `.aletha/.cache/`. A page never calls GitHub to be shown; a
  button runs the same fetch again. Every page says when its snapshot was taken.
- **The clone:** the policy of the default branch, git history, the evidence at the heads it holds.
  Pull-request code is read as data; nothing of it is checked out or run.
- **`.aletha/samples.jsonl`:** the outcomes of the post-merge sample.

## What it never stores

- **No source code and no diff.** A page names changed paths and links to GitHub for the rest.
- **No token.** It is read from `GITHUB_TOKEN`, else `GH_TOKEN`, stays in the process, goes only into
  the `Authorization` header of calls to the API, and is on no page, in no log line and in no file.
- **No session.** The session ends with the process; nothing of it is on disk.

## What it writes

| Where                   | What                                             | When                                  |
| ----------------------- | ------------------------------------------------ | ------------------------------------- |
| GitHub                  | one review: an approval or a request for changes | the reviewer confirms it              |
| `.aletha/samples.jsonl` | the outcome of one sampled change                | the reviewer records it               |
| `.aletha/.cache/`       | a new snapshot                                   | the reviewer presses the fetch button |

It never merges, changes no policy and no setting. A request for changes shows the
`aletha correct add` line that would put it into the correction queue, and runs nothing itself.

## Threats of a loopback server

Loopback keeps other machines out. It keeps out neither the other programs and users of this
machine, nor the web pages open in the reviewer's browser.

| Threat                                                                                          | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A foreign site whose name resolves to `127.0.0.1` (DNS rebinding)                               | Bound to `127.0.0.1` only. A request whose `Host` is not exactly the printed address, `127.0.0.1:<port>`, is refused before anything is read; `localhost` is refused too.                                                                                                                                                                                                                                                                                                                                        |
| A foreign site that sends a request to the port (cross-site request)                            | Every change is a `POST` that carries a token of the session and whose `Origin` is exactly the cockpit's own, port included; a missing `Origin` and `Origin: null` are refused too. A `GET` changes nothing. The session cookie is `HttpOnly` and `SameSite=Strict`, which stops other sites but not other ports, see the next row.                                                                                                                                                                              |
| Another user or program on the machine that finds the port                                      | Without a session every request is refused. The start prints, to the terminal alone, an address with a random key that opens one session and is then spent.                                                                                                                                                                                                                                                                                                                                                      |
| A page of another server on `127.0.0.1`, such as another user's, open in the reviewer's browser | Cookies and `SameSite` do not separate ports: such a page counts as the same site, and its server would get a cookie set for `/`. So every page lives below a random path of the session, and the cookie's `Path` is that path. No other port learns it: `Referrer-Policy: same-origin` sends it no `Referer` (`no-referrer` would turn the `Origin` of the cockpit's own forms into `null`), and no page loads or links the path elsewhere. Framing is refused with `frame-ancestors 'none'`, sent as a header. |
| Text a pull request wrote (title, path, branch, claim, transcript, media)                       | Escaped where it is shown, never followed. A strict Content Security Policy allows no script from elsewhere, no embedded frame and no form to another origin. Media come from the validated bundle by index, never by a path in the address. Responses are not cached.                                                                                                                                                                                                                                           |
| A stale page: the head moved after it was shown                                                 | The review names the head that was shown. The server asks GitHub for the head again before it sends, and refuses with a link to the new state.                                                                                                                                                                                                                                                                                                                                                                   |

**Not covered:** a program that runs as the same user. It can read the environment, the clone and the
browser profile, so it needs no cockpit to misuse the token. Give the token no more than the
reviewer needs: pull requests read and write, contents, Actions and checks read, on this repository.

## An approval is a person's act

- Approving on evidence is offered only while the queue's rule says that the evidence alone is
  enough: valid proofs at this head, green checks, no path that is never automatic. Before it sends, the
  server fetches the head, the base branch and its policy, the checks, the reviews and the changed
  paths from GitHub again and asks the rule over those, never over the snapshot the page came from;
  a failed fetch sends nothing. Otherwise the page says what is missing and links to GitHub.
- It is a GitHub review by the reviewer's own account for exactly that head, so GitHub's rules
  (code owners, dismissal, "not your own pull request") apply to it unchanged. The server refuses the
  author's own pull request itself, with the reason.
- An App's or a workflow's token is refused. Such an approval would let an automation vouch for
  another one, and the trust quota would count it as a person's.
- The review's first line is `<!-- aletha:evidence-review -->`, then the criteria that were shown and
  the digest of the bundle. [`metrics fetch`](metrics-github-snapshot.md) reads the marker, so the
  trust quota can tell a review on evidence from one on the diff.
- There is no approval of several pull requests at once and none without the evidence view.

**The order** (`submitReview` in `packages/cli/src/cockpit/approve.ts`):

1. The token. One of an App or a workflow (`ghs_…`, `ghu_…`) is refused before any call, and one whose
   account is not a person after `GET /user`.
2. The pull request, its checks, reviews, paths and evidence, and the policy and gate config of the
   **default branch**, as GitHub has them now. A pull request that changes its own policy is judged by
   the merged one.
3. The queue's rule over those. Whatever it finds missing is the refusal. The proofs are read from the
   clone, so the clone has to hold the head.
4. Head, base branch, author and state of the pull request once more, right before sending.
5. One `POST` of the review with `commit_id` set to the head that was shown.

The clone's copy of the base branch has to be the one GitHub has: step 3 refuses with the `git fetch`
otherwise, because evidence that is stale can look current against an older one.

A head that moves between 4 and 5 leaves a short window. GitHub records the review for the commit it
names, so where the repository dismisses stale approvals the new head has none; where it does not, GitHub
counts the approval for the new head too. Switch "Dismiss stale pull request approvals when new commits
are pushed" on. When GitHub answers the `POST` with anything but a plain yes or a refusal (4xx), the page
says that nobody knows whether the review is there, and nothing is sent again. The queue leaves out a
pull request that was reviewed here until the next fetch brings GitHub's own answer.

Ctrl-C sends nothing that was not sent yet. A review that is on its way is waited for, and the terminal
says so at once and then what came of it. A second Ctrl-C, more than a second later, ends the cockpit
without the answer and says that nobody knows it. (npm sends its child one Ctrl-C twice.)

Whoever tries again after an unclear answer is told when GitHub has such a review of this head already;
nothing more is sent then.

A request for changes needs one sentence, goes the same way with `REQUEST_CHANGES`, and is offered in the
same place: what the evidence shows is judged, the rest belongs on GitHub.

## Accessibility

The PRD asks for WCAG 2.1 AA. Three layers, since none is enough alone:

1. **By construction:** the pages' markup and colours, tested with the pages. A dialog is the browser's
   own (`<dialog>`, opened by `command="show-modal"`), so it holds the focus, closes with Escape and
   gives the focus back without a script. That needs a recent browser: Chrome or Edge 135, Firefox 144,
   Safari 26.2.
2. **On the running cockpit:** the feature `cockpit-accessibility` of the `verify-aletha` skill runs
   axe-core (4.14.1, MPL-2.0, a dev dependency that no package ships) over every page, both dialogs and
   a refusal, light and dark, at 320 and 1280 pixels, and fails on any finding of the tags `wcag2a`,
   `wcag2aa`, `wcag21a` and `wcag21aa`. It also goes from the queue to a sent approval by keyboard alone
   and fails on a stop without a visible focus. `--plant contrast` puts an unreadable heading in, to
   show that a finding turns it red.
3. **By a person:** the list below. No tool finds everything that can be wrong.

| To check with a screen reader and at 200 % zoom                             | Success criterion   |
| --------------------------------------------------------------------------- | ------------------- |
| The order in which queue and evidence view are read makes sense             | 1.3.2               |
| Each heading, link and button says out of context what it is about          | 2.4.4, 2.4.6        |
| A verdict is understood without its colour and its lamp                     | 1.1.1, 1.4.1        |
| The dialog announces its title, and what approving does and does not do     | 4.1.2, 3.3.2        |
| The outcome of a form is announced, and a refusal says what to do           | 4.1.3, 3.3.1, 3.3.3 |
| A sparkline's table says the same as its line                               | 1.1.1               |
| At 200 % and with the text spacing of 1.4.12 nothing is cut off or overlaps | 1.4.4, 1.4.12       |

Last done: not yet. Whoever does it writes the date, the browser and the screen reader here.

## What a hosted form would have to add

Not planned in this form, and no reason to bend the local one:

- **Sign-in** and a check of each person's rights on each repository, instead of one session with one
  person's token.
- **An App or an OAuth flow** for GitHub, so that a review still comes from the person's own account,
  and a store for its tokens.
- **A store of its own** for metadata, metrics and evidence, still without source code, with an EU
  region, retention and deletion. Evidence can show what an app displays: that is the data to
  protect.
- **Separation of tenants,** an audit log of who saw and approved what, and rate limits.

The pages and the queue's rule are pure code over snapshots and would carry over; the session, the
token and this threat table would not.
