## Summary

You asked to put the website and its docs online through GitHub Pages. The site you picked (the
landing page and 14 docs pages) now lives in `docs/site/`, and a new workflow deploys that folder
to Pages from `main`. Turning Pages on is a repository setting, so it is now a key in
`.github/repo-settings.json` that your setup command diffs and applies. Nothing goes live until you
apply the setting and run the workflow once (see After merge).

## Changes

- `docs/site/`: the static site, 15 pages, no build step; links are relative, so it works under
  `https://alxbiermann.github.io/aletha/`.
- `.github/workflows/pages.yml`: deploys `docs/site/` to Pages on each push to `main` that touches
  it, and when run by hand; only `main` is ever published; every action is pinned by commit SHA.
- `.github/repo-settings.json`: new key `pages.build_type: "workflow"`.
- `node tools/setup/github.mjs` reads the Pages site (a 404 means Pages is off), prints
  `pages: live off, expected "workflow"` or `pages.build_type: live …, expected …`, and with
  `--apply` creates the site (`POST repos/{repo}/pages`) or changes its source (`PUT`), as its last
  write, so a failing Pages call cannot keep the ruleset from being repaired.
- `docs/site/**` is a protected path (`.aletha/policy.json`, generated `.github/CODEOWNERS`,
  `AGENTS.md`): every change to the public site waits for your merge, as the reviewer asked.
- `docs/architecture/ruleset.md` and `protected-paths.md` describe both changes.
- Two layout fixes on the landing page: the closing headline "Pre-release." is sized to its
  column (one line with the web font, wraps instead of overflowing without it), and long values in
  the scroll story wrap, so the page no longer scrolls sideways at 360 px.

## After merge

- First, in your own terminal, in an up-to-date checkout of `main`:
  `node tools/setup/github.mjs --apply`. It should print
  `setup: applied pages (POST repos/AlxBiermann/aletha/pages)` and end with `setup: in sync`.
- Then deploy once: `gh workflow run pages --ref main` (or Actions → pages → Run workflow). The
  run that the merge itself starts fails, because Pages is still off at that moment.
- Last, open `https://alxbiermann.github.io/aletha/` and check the landing page and one docs page.

## Risks and deviations

- The site is public, although the repository is private: a Pages site of a private repository is
  visible to everyone unless the account is on GitHub Enterprise Cloud. Everything in `docs/site/`
  is written for that (no secrets, it says the repository is private and pre-release).
- Pages for a private repository needs a paid plan (GitHub Pro, Team or Enterprise). On GitHub Free
  the first After-merge step fails with GitHub's error for `POST repos/AlxBiermann/aletha/pages`;
  Pages is the only difference today, so nothing else is written either.
- "View on GitHub" on the site points at the private repository, so visitors without access get a
  404 there.
- The pages load one stylesheet from Google Fonts, a request to a third party for every visitor.
- Each deployment of a private repository's Pages site runs on Actions minutes; one run per merge
  that changes `docs/site/`.
- The site repeats facts that change: the 18 gate check ids and the CLI's commands. Nothing checks
  them against `.aletha/gate.json` or `--help` yet, so a later change there leaves the site stale.
- This PR touches protected paths (`.github/`, `tools/`), so it waits for your merge.

## Untested until merge

- The workflow itself: Pages deploys only from `main` once Pages is on. The gate checks that its
  actions are pinned; the CI workflow lint checks the rest.
- `--apply` against the real GitHub API: the new calls are tested against the in-memory stand-in in
  `tools/setup/github.test.mjs`. The 404 text it relies on (`gh: Not Found (HTTP 404)`) is what
  `gh api repos/AlxBiermann/aletha/pages` prints today.
- The site in browsers other than Chromium, and at widths below 360 px.
