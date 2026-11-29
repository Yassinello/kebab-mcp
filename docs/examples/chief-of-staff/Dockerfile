# Kebab House chief of staff — runtime image (COS-03).
#
# Claude Code (pinned) + Bun (for the Telegram channel plugin) + tmux + cron.
# Nothing host-specific: it runs on Railway, Fly, Render, a VPS or your own
# machine, as long as /data is a persistent volume. No secret is baked in:
# every credential comes from the environment at run time (see README.md).
FROM node:22-bookworm-slim

# MCP skills (the skills extension Kebab House serves) need Claude Code
# 2.1.331 or later. Bump deliberately, then rerun the recipe in
# docs/CHIEF-OF-STAFF.md.
ARG CLAUDE_CODE_VERSION=2.1.332
ARG BUN_VERSION=1.4.5

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates cron curl git jq procps tmux tzdata \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --no-audit --no-fund \
    "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    "bun@${BUN_VERSION}" \
  && npm cache clean --force \
  && claude --version \
  && bun --version

# The agent runs as an unprivileged user; start.sh (root) prepares /data,
# starts cron, then drops to this user.
RUN useradd --uid 1001 --create-home --home-dir /home/cos --shell /bin/bash cos

COPY . /opt/cos
RUN chmod 0755 /opt/cos/start.sh /opt/cos/scripts/*.sh

ENV TZ=Europe/Paris \
    HOME=/data/home \
    COS_DATA=/data

WORKDIR /data
CMD ["/opt/cos/start.sh"]
