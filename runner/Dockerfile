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
# The Telegram channel plugin (anthropics/claude-plugins-official,
# external_plugins/telegram v0.0.7), pinned to one commit and installed at
# build time. Keep in sync with PINNED_PLUGIN_COMMIT in src/plugin-pin.mjs.
ARG TELEGRAM_PLUGIN_COMMIT=0fbfda5a91f4adc311daca25acc99132f40f0b6e

# git: the plugin marketplace is cloned over HTTPS (at build time only).
# bsdutils (in the base image) provides `script`, the PTY for the channel session.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git procps tini \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund \
    "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    "bun@${BUN_VERSION}" \
  && npm cache clean --force \
  && claude --version && bun --version && command -v script

# Install the plugin into a read-only seed folder. The official marketplace
# refuses a commit as `ref`, so: add it, check out the pinned commit, install
# from that checkout, and fail the build if the result is not that commit.
# At run time the supervisor copies this seed to the volume (src/plugin-pin.mjs):
# no clone at first start, no silent upgrade.
RUN set -eu; \
  export HOME=/tmp/seed-home CLAUDE_CONFIG_DIR=/opt/runner/plugin-seed DISABLE_AUTOUPDATER=1; \
  mkdir -p "$HOME" "$CLAUDE_CONFIG_DIR"; \
  claude plugin marketplace add anthropics/claude-plugins-official; \
  M="$CLAUDE_CONFIG_DIR/plugins/marketplaces/claude-plugins-official"; \
  git -C "$M" fetch --quiet --depth 1 origin "$TELEGRAM_PLUGIN_COMMIT"; \
  git -C "$M" -c advice.detachedHead=false checkout --quiet "$TELEGRAM_PLUGIN_COMMIT"; \
  claude plugin install telegram@claude-plugins-official; \
  node -e 'const [f, sha] = process.argv.slice(1); const e = require(f).plugins["telegram@claude-plugins-official"][0]; if (e.gitCommitSha !== sha) { console.error("plugin is at " + e.gitCommitSha + ", not " + sha); process.exit(1); } require("fs").statSync(e.installPath + "/server.ts");' \
    "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json" "$TELEGRAM_PLUGIN_COMMIT"; \
  find "$CLAUDE_CONFIG_DIR" -mindepth 1 -maxdepth 1 ! -name plugins ! -name settings.json -exec rm -rf {} +; \
  rm -rf "$HOME"; \
  chmod -R a+rX,go-w "$CLAUDE_CONFIG_DIR"

RUN useradd --uid 1001 --user-group --home-dir /data/home --no-create-home --shell /usr/sbin/nologin runner

COPY --chown=root:root package.json /opt/runner/package.json
COPY --chown=root:root src /opt/runner/src
COPY --chown=root:root docker-entrypoint.sh /opt/runner/docker-entrypoint.sh
RUN chmod 0755 /opt/runner/docker-entrypoint.sh

# The channel session's permission rules (src/claude-settings.mjs) as
# managed settings: root-owned, so the session's user cannot loosen them.
# The supervisor also passes the same rules with --settings.
RUN mkdir -p /etc/claude-code \
  && RUNNER_DATA_DIR=/data CLAUDE_CONFIG_DIR=/data/claude node /opt/runner/src/claude-settings.mjs > /etc/claude-code/managed-settings.json \
  && chmod 0644 /etc/claude-code/managed-settings.json \
  && grep -q mcp__plugin_telegram_telegram__reply /etc/claude-code/managed-settings.json

ENV NODE_ENV=production \
    RUNNER_BIND=0.0.0.0 \
    RUNNER_PORT=8787 \
    RUNNER_DATA_DIR=/data \
    CLAUDE_CONFIG_DIR=/data/claude \
    RUNNER_PLUGIN_SEED_DIR=/opt/runner/plugin-seed \
    DISABLE_AUTOUPDATER=1

VOLUME ["/data"]
EXPOSE 8787
WORKDIR /data

# /healthz answers 503 when the bot is deaf or stopped retrying (src/server.mjs).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||process.env.RUNNER_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# The entrypoint starts as root only to hand /data to the `runner` user
# (hosted volumes are mounted root-owned), then drops privileges for good.
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/runner/docker-entrypoint.sh"]
CMD ["node", "/opt/runner/src/server.mjs"]
