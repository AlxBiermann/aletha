# Image of an isolated agent session (#132): `node tools/identity/agent-session.mjs --container`
# builds it (tag trellis-agent:<hash of this file>) and runs the harness in it. It holds tools
# only: no credential, no App key, no repository. The launcher mounts the standalone clone and the
# token directory at run time and runs it as the host user, with a tmpfs home and a read-only root
# filesystem. See docs/architecture.md, "Agent sessions".
#
# Stage `base`: Node, git, gh and pnpm. Stage `harness` (the default): plus both harnesses.

# node:24.14.1-bookworm-slim, the multi-arch index (linux/amd64, linux/arm64).
FROM node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c AS base

ARG GH_VERSION=2.105.0
ARG PNPM_VERSION=11.25.0

# gh from GitHub's signed apt repository (https://github.com/cli/cli/blob/trunk/docs/install_linux.md),
# pinned to one version; it installs to /usr/bin/gh, the path the launcher names as the real gh.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends "gh=${GH_VERSION}" \
  && rm -rf /var/lib/apt/lists/*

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
