# Agent sessions

- **Agent sessions (#126).** `node tools/identity/agent-session.mjs -- omp` and
  `node tools/identity/agent-session.mjs -- claude` start the harness from the repository root;
  run `node tools/identity/agent-session.mjs --check` first (`--check -- <cmd>` starts `<cmd>`
  after a green check). The launcher is tier **convention** (owner decision D2 on #29): it
  prevents accidents, so that a skill's `gh` call, a commit or a push inside the session acts as
  the App, and a broken App path fails instead of falling back to the owner's login. It does not
  stop a process that deliberately runs the real `gh` by absolute path with the default config
  directory, reads the owner's keychain, sets its own git config (`git -c credential.helper=…`)
  or uses an SSH key: tier **isolated** (#132, below), a container with only the App's token
  source, closes that. At start the launcher mints one installation token to learn the App's slug and
  bot user and drops it; the session's environment never holds a token, because a session
  outlives the 1-hour token. The environment, variable by variable:
  - `PATH` starts with `tools/identity/bin`, once; its `gh` runs
    `app-token.mjs exec -- "$ALETHA_REAL_GH"`, so every call gets a fresh token in its own child.
    `ALETHA_REAL_GH` is the first `gh` on `PATH` outside that directory (none: the launcher
    refuses). Before anything is minted, the wrapper refuses every `gh auth` subcommand but
    `status`, `--show-token`, and a jq filter that reads the environment (`$ENV` or `env` as a
    word, in any `-q`/`--jq` form, short-flag bundles such as `-iq` included). It finds the group
    and subcommand as cobra does: before them, an option without `=` takes the next word
    (`gh --hostname github.com auth token`, `gh --secure-storage -- auth token`).
  - `GH_CONFIG_DIR` is `~/.config/aletha/gh-agent`, created with mode 700 when a harness starts;
    a `hosts.yml` in it (a stored login) is refused. Without an App config `gh` fails; it never
    finds a stored login.
  - Removed: every `GH_*TOKEN` and `GITHUB_*TOKEN` variable, `GIT_CONFIG_PARAMETERS` (git reads
    it after `GIT_CONFIG_COUNT`, so it could add a helper back) and `SSH_AUTH_SOCK`.
  - git config through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`, after the
    entries the environment already declares and never in a config file: `credential.helper` and
    `credential.https://github.com.helper` reset to empty, `http.<url>.extraheader` reset for
    `https://github.com/`, each of origin's URLs and every github.com URL that git's config files
    name in an extra-header key (listed by name, values never read), then the App's helper
    (`app-token.mjs git-credential`, run with the launcher's `node`) for `https://github.com`;
    `GIT_TERMINAL_PROMPT=0` and an empty `GIT_ASKPASS`. A test runs `git credential fill` with a
    home whose git config names owner helpers: none of them is called. git's curl also answers a
    401 from a netrc file before any helper, so a `machine github.com` or `default` entry in
    `$NETRC`, `~/.netrc` or `~/_netrc` is refused.
  - `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` name the bot
    user (`<id>+<slug>[bot]@users.noreply.github.com`); `ALETHA_APP_CONFIG` is the config the
    launcher used; `ALETHA_AGENT_SESSION=convention` marks the session for the doctor (below).
  - **SSH:** every fetch and push URL of `origin` (`insteadOf` expanded) must be an
    `https://github.com/` URL, or the launcher refuses and names `git remote set-url`: an SSH
    remote would push with the owner's key. Key files under `~/.ssh` are neither read nor
    blocked.

  `--check` prints one line per finding, never a secret, and creates nothing (not even the config
  directory): the tier and what it does not stop; whether an owner-capable credential is
  reachable by ordinary means (a stored `gh` login in the default config directory, by login and
  storage as `gh auth status` prints them, for example `keyring`; a git credential helper or
  github.com extra headers in git's config files, by scope; a netrc entry for github.com; an SSH
  agent socket; a token variable in the launcher's environment). A probe whose answer it does not
  recognise counts as reachable, never as absent. Then, inside the session, `gh api /user` must
  be refused as an integration, `gh api /installation/repositories` must list exactly
  `board.repo`, git's effective helper must be the App's, and `git ls-remote origin HEAD` must
  succeed. The last line ends `owner-capable credential reachable: yes` or `no`; a reachable
  credential is reported, not failed, because this tier allows it. **Not controlled**, in both
  harnesses: what does not run through the session's environment, such as MCP servers and
  plugins with credentials of their own configuration (a GitHub MCP server with a personal token
  acts as that token's user), and shell start-up files that a harness's shell tool sources
  (Claude Code's Bash tool replays a snapshot of the user's shell configuration): one that
  rebuilds `PATH` puts the real `gh` first, which then finds no login and fails, but one that
  exports `GH_TOKEN` acts as that token's owner. Inside a session `command -v gh` must name
  `tools/identity/bin/gh`. The App's own installation token stays readable to a process that asks
  the wrapped `gh` for it on purpose (a `gh` extension or a shell alias, which run with the call's
  environment): it is the App's, lives at most an hour, and the wrapper refuses the plain forms
  (`gh auth token`, `--show-token`, a jq filter reading the environment). `.claude/settings.json` and
  `.omp/hooks/pre/aletha.ts` need no change: both harnesses hand their shell tools the launched
  environment. Under `identity.agent: shared` the launcher warns that the ticket tools' board
  calls still need the owner's login (#127, #130); sessions started without it are unchanged.

- **Tier isolated (#132).** From a checkout the container cannot write (the primary one, on
  `main`), with a standalone clone beside it,
  `node tools/identity/agent-session.mjs --container --clone <dir> -- pnpm install --frozen-lockfile`
  once, then `node tools/identity/agent-session.mjs --container --clone <dir> -- omp` (or
  `-- claude`) runs the harness in a container (Docker CLI; `--dry-run` prints the `docker` lines
  of the network, the proxy and the session and creates nothing, `--image <tag>` takes a local
  image for the session). The image comes from the
  launcher checkout's `tools/identity/container/Dockerfile` (Node 24 base pinned by digest; `git`,
  `gh`, `pnpm` and both harnesses, pinned versions, `gh` from its GitHub release with a checksum
  per architecture; no credential, no repository), tagged
  `aletha-agent:<hash of the Dockerfile>` and built when missing. The guarantee: the session's
  process tree reaches exactly one credential source, the App's installation token, and nothing
  of the owner's; nothing on the host is writable but the clone.
  - **The launcher never runs the clone.** The container writes the clone, so the host must not
    run anything from it: the launcher's code, `.aletha/policy.json` and Dockerfile come from the
    launcher's own checkout, it calls no git in the clone, and `--clone` is refused when it is or
    holds or lies in that checkout. Starting the launcher from inside the clone would run code the
    container wrote, with the owner's environment and the App key, at the next start.
  - **Mounts:** the clone read-write at its own host path (git's paths stay valid; also the
    working directory) and the token directory read-only at `/run/aletha`; tmpfs for
    `/home/agent` and `/tmp`; a read-only root filesystem, no capabilities,
    `no-new-privileges`, the host user's uid and gid (files in the clone stay the owner's). No home
    directory, `~/.config`, `~/.gitconfig`, `~/.ssh`, SSH agent socket, Docker socket, keychain or
    App key: macOS's keychain is not reachable from a Linux container at all.
  - **Standalone clone only** (owner decision on #132). A linked worktree's `.git` is a file that
    points into the primary checkout's `.git`; git there needs that directory writable, and a
    container that can write it can set `core.fsmonitor`, `core.sshCommand`, `credential.helper`,
    `core.hooksPath`, an alias or a hook that the next `git status` of the owner or of any host
    session runs with the owner's credentials. Nobody reviews `.git/config`, unlike `.githooks/` in
    a PR. So `--container` refuses a checkout whose `.git` is a file (and one with object
    alternates, whose objects lie outside the mount) and names the clone command. Rejected
    alternative: mounting the primary's `.git` with read-only overlays for `config` and `hooks`
    only; `info/`, `worktrees/<n>/config.worktree`, `objects/info/alternates` and other files git
    executes or follows stay writable, so the overlay list would be a deny-list that git's next
    feature outgrows. Cost: a clone and an install per session (`node_modules` is built inside,
    for Linux), no object store shared with the primary checkout, and the ticket flow there is
    `node tools/ticket.mjs start <N>` without `--worktree` (WIP, overlap and status live in the
    issue labels, so nothing needs the primary checkout). Treat the clone as the container's: run
    nothing from it on the host, git included (its `.git/config` may set `core.fsmonitor`).
  - **Token source:** the App key never enters the container. The launcher, on the host and the
    only process that reads the key (through `app-token.mjs`), mints an installation token and
    keeps it in `token.json` in a private directory under the OS temp dir (mode 700, the file 600,
    replaced in one rename), next to an App config `{ appId, tokenFile }` without a key path. It
    mints anew when the token reaches 30 minutes left (a deadline from `expiresAt`, not a poll;
    a failed mint is reported and tried again a minute later) and removes the directory when the
    container ends, also on failure. Inside, `ALETHA_APP_CONFIG` names that config, and
    `app-token.mjs` reads the token from the file (`tokenFile` instead of `privateKeyFile`; exactly
    one of them), refusing one that expires within the caller's margin; so the `gh` wrapper, git's
    helper and the ticket tools work unchanged. The token is on the host's disk for the session's
    life, readable by the owner's user, which can read the key anyway. The launcher mints before it
    creates the directory; a launcher killed with `SIGKILL` or a crash mid-session leaves the
    directory behind (`aletha-agent-token-*` under the OS temp dir), with a token valid for at
    most an hour.
  - **Environment:** built by the launcher, never inherited: `TERM`, `COLORTERM`, `LANG`,
    `LC_ALL`, the image's `PATH` and the tmpfs home, then the convention session's variables for
    the image's paths (`/usr/local/bin/node`, `/usr/bin/gh`) with `ALETHA_AGENT_SESSION=isolated`.
    The model providers' API key variables (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`,
    `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) pass by name only, so their values
    never reach `docker`'s argv. No `--env-file`, no `ALETHA_*` of the host. A harness's own
    stored login (in the owner's home) is not there: give it an API key variable.
  - **Harness inside:** the harness, its shell tool, the stop hook and the command guard all run
    in the container (`.claude/settings.json` and `.omp/hooks/pre/aletha.ts` call `node` on the
    clone's files). A harness outside with a shell inside would leave its own tools on the host.
  - **Network (#354).** The session's container is on an internal Docker network and on no other:
    no route leaves it, its DNS answers no outside name, and the host has no address on it
    (`gateway_mode_ipv4=isolated`; an engine before 28 ignores that without a word, so the launcher
    refuses one before it builds or mints anything), so neither
    `host.docker.internal` nor a port the host publishes is reachable. The only way out is a second
    container on that network and on the default bridge, which runs the launcher checkout's
    `tools/identity/egress-proxy.mjs` (Node builtins, mounted read-only, in the launcher's own image
    also under `--image`). It opens a tunnel (`CONNECT`) to port 443 of these hosts and refuses
    every other host, port, IP address and plain HTTP request with 403:
    - `github.com`, `api.github.com`, `*.githubusercontent.com`, `registry.npmjs.org`;
    - the API host of each model provider key variable the session gets: `api.anthropic.com`
      (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`), `api.openai.com` (`OPENAI_API_KEY`),
      `generativelanguage.googleapis.com` (`GEMINI_API_KEY`), `openrouter.ai`
      (`OPENROUTER_API_KEY`).

    The session finds the proxy through `HTTPS_PROXY` and `HTTP_PROXY` (both spellings), with
    `NO_PROXY=127.0.0.1,localhost` and `NODE_USE_ENV_PROXY=1` for Node's `fetch`; a tool that ignores
    them reaches nothing. **What a session can no longer fetch:** everything else, such as the
    Playwright browser (`cdn.playwright.dev`), so proofs and `aletha drive web` that need it run
    outside or in an `--image` that has it; apt, PyPI, crates.io or any other registry; web pages;
    a harness's telemetry and update check. Network and proxy are both named
    `aletha-egress-<pid of the launcher>`. They start before the session's container and go after
    it, also when it fails; what a killed launcher left behind is removed at the next start, the
    network once its session's container has ended. A
    refused request is a line in `docker logs aletha-egress-<pid>` while the session runs.

  - **Not controlled:** what goes through an allowed host. A session can push to any repository the
    App's token reaches and send data to GitHub, the npm registry or the model provider, and the
    proxy sees the host a client names, not what the TLS inside the tunnel asks for. Also not
    controlled: an MCP server or plugin the harness is configured with inside, and what the clone's
    files make a reviewer's machine do once a PR from it merges (reviewed in the PR as always).
- **Tier doctor (#132).** `node tools/identity/agent-session.mjs doctor` prints the claimed tier
  (`ALETHA_AGENT_SESSION`: `isolated`, `convention`, else `none`) and one line per observation,
  each read-only and without a secret: container (`/.dockerenv`, `/run/.containerenv`); `gh` first
  on `PATH` is the session's wrapper; the App token source (the launcher's token file, or the key
  and whether it is readable); the git common dir inside the checkout; the egress (#354):
  `restricted` when a direct connection to a public address (1.1.1.1) fails and the proxy refuses
  a host on no list (`example.com`), `open` when either works, else `unknown` (offline, or no
  proxy), reported only and no condition of a tier; and the owner's sources:
  token variables other than an installation token (`ghs_`), by name; a stored `gh` login in the
  default config directory (`gh auth status` with `GH_CONFIG_DIR` and token variables unset, by
  login and storage); a readable `gh` `hosts.yml`; a macOS keychain item `gh:github.com`
  (`security find-generic-password` without `-w`, exit code only); git credential helpers and
  github.com extra headers in git's config files; a netrc entry for github.com; an SSH agent
  socket; readable files in `~/.ssh` other than public keys, `known_hosts`, `config` and
  `authorized_keys`, by name, never opened; a Docker daemon (`DOCKER_HOST`, or a socket at
  `/var/run/docker.sock`, `/run/docker.sock`, `~/.docker/run/docker.sock`), which can mount the
  host's files. The last line is
  `doctor: tier <tier>; owner-capable credential reachable: yes|no`, `<tier>` the highest the
  observations support: convention needs the wrapper first and no owner token variable; isolated
  needs that, a container, a readable token file as App source and no readable key, the common
  dir inside the checkout and no owner source. It exits 1, after a line naming every gap, when
  the claimed tier is higher than that; else 0. The verdict is a pure function (`classify` in
  `tools/identity/doctor.mjs`). `--check` stays the convention session's start check. The doctor
  reports from inside the session, whose process can set every variable it reads: it shows a
  session what it can reach, it does not attest the tier to anyone else.
- **Tiers and the levels (K-1, #23).** Proposal for the K-1 criteria, the owner's to confirm
  there: tier isolated is a criterion for auto-merge and for parallel agents (level 3), because
  only there a session cannot act as the owner; tier convention suffices for supervised work,
  where a human reads every PR before it merges. For a criterion, the tier must be attested from
  outside the session (by the launcher, for example in the PR's identity section), not by the
  doctor's own report.
