# Doggybrain Runner — R0 prototype image.
#
# A small supervisor web page (node:http, no dependencies) that connects
# Claude Code and pairs the Telegram channel without a terminal.
#   build:  docker build -t doggybrain-runner:r0 runner
#   run:    see docker-compose.example.yml and README.md
FROM node:22-bookworm-slim

# Claude Code pinned: the login output and the channel plugin's state files
# were checked against this version (docs/research/2026-11-runner-r0-findings.md).
# Bump deliberately, then redo the manual R0 test.
ARG CLAUDE_CODE_VERSION=2.1.332
# The Telegram channel plugin's MCP server runs on Bun.
ARG BUN_VERSION=1.4.5

# git: the plugin marketplace is cloned over HTTPS.
# bsdutils (in the base image) provides `script`, the PTY for the channel session.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git procps tini \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund \
    "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    "bun@${BUN_VERSION}" \
  && npm cache clean --force \
  && claude --version && bun --version && command -v script

RUN useradd --uid 1001 --user-group --home-dir /data/home --no-create-home --shell /usr/sbin/nologin runner

COPY --chown=root:root package.json /opt/runner/package.json
COPY --chown=root:root src /opt/runner/src
COPY --chown=root:root docker-entrypoint.sh /opt/runner/docker-entrypoint.sh
RUN chmod 0755 /opt/runner/docker-entrypoint.sh

ENV NODE_ENV=production \
    RUNNER_BIND=0.0.0.0 \
    RUNNER_PORT=8787 \
    RUNNER_DATA_DIR=/data \
    CLAUDE_CONFIG_DIR=/data/claude \
    DISABLE_AUTOUPDATER=1

VOLUME ["/data"]
EXPOSE 8787
WORKDIR /data

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||process.env.RUNNER_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# The entrypoint starts as root only to hand /data to the `runner` user
# (hosted volumes are mounted root-owned), then drops privileges for good.
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/runner/docker-entrypoint.sh"]
CMD ["node", "/opt/runner/src/server.mjs"]
