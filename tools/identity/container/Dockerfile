# Image of an isolated agent session (#132): `node tools/identity/agent-session.mjs --container`
# builds it (tag aletha-agent:<hash of this file>) and runs the harness in it. It holds tools
# only: no credential, no App key, no repository. The launcher mounts the standalone clone and the
# token directory at run time and runs it as the host user, with a tmpfs home and a read-only root
# filesystem. See docs/architecture/agent-sessions.md.
#
# Stage `base`: Node, git, gh and pnpm. Stage `harness` (the default): plus both harnesses.

# node:24.14.1-bookworm-slim, the multi-arch index (linux/amd64, linux/arm64).
FROM node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c AS base

ARG GH_VERSION=2.108.0
# From gh_<version>_checksums.txt of the same release.
ARG GH_SHA256_AMD64=76a64c047e63e296c7dc193ec56918dd852b6da8f1dbeeab5e60eb1faed01b7f
ARG GH_SHA256_ARM64=dc79baf37de1cd59e48ea51176ab2e2f86822da14fc1f7aec7a9c5f6792843ac
ARG PNPM_VERSION=11.25.0

# gh from its GitHub release, where old versions stay (GitHub's apt repository keeps only the newest,
# #1248), checked against the pinned sha256; it installs to /usr/bin/gh, the path the launcher names
# as the real gh.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && arch="$(dpkg --print-architecture)" \
  && case "$arch" in \
    amd64) sha256="$GH_SHA256_AMD64" ;; \
    arm64) sha256="$GH_SHA256_ARM64" ;; \
    *) echo "no pinned gh for $arch" >&2; exit 1 ;; \
  esac \
  && curl -fsSL -o /tmp/gh.deb "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_${arch}.deb" \
  && echo "$sha256  /tmp/gh.deb" | sha256sum --check --strict \
  && apt-get install -y --no-install-recommends /tmp/gh.deb \
  && rm -rf /tmp/gh.deb /var/lib/apt/lists/*

RUN npm install --global "pnpm@${PNPM_VERSION}" && npm cache clean --force

# A non-root user; the launcher runs the container as the host user's uid and gid instead, so
# files written into the clone stay the owner's.
RUN useradd --create-home --uid 1001 agent
USER agent
WORKDIR /home/agent

FROM base AS harness

ARG CLAUDE_CODE_VERSION=2.1.330
ARG BUN_VERSION=1.4.5
ARG OMP_VERSION=19.1.1

USER root
# omp runs on Bun; both harnesses land in /usr/local/bin, on the session's PATH.
RUN npm install --global "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "bun@${BUN_VERSION}" \
  && BUN_INSTALL=/usr/local bun install --global "@oh-my-pi/pi-coding-agent@${OMP_VERSION}" \
  && npm cache clean --force \
  && rm -rf /root/.bun /root/.cache
USER agent
