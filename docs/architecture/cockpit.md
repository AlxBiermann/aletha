# Cockpit

The contract of `aletha cockpit serve` and of an approval given in it (PRD K-1, K-3), written before
the server: #1237 builds it, #1229 builds the data and the pages it serves
(`docs/architecture/cockpit-pages.md` there, with the interfaces the server calls). Nothing on this
page exists in the product yet.

Decided by the owner on 2026-12-21: the cockpit runs on the reviewer's machine, bound to loopback,
with the reviewer's own token for GitHub from the environment. No hosting, no account. The only traffic
that leaves the machine is the reviewer's own calls to GitHub.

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

## Accessibility

The PRD asks for WCAG 2.1 AA. Three layers, since none is enough alone:

1. **By construction:** the pages' markup and colours, tested with the pages (#1229).
2. **On the running cockpit:** axe over every page and the approval, light and dark, at 320 and 1280
   pixels, without a finding of the tags `wcag2a`, `wcag2aa`, `wcag21a` and `wcag21aa`; and the way
   from the queue to an approval by keyboard alone, with visible focus and an announced result (#1237).
3. **By a person:** a short checklist for what no tool shows, such as a meaningful order and
   understandable texts, with the date it was last done (#1237).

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
