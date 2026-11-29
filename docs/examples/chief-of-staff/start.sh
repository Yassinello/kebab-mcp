#!/usr/bin/env bash
# Kebab House chief of staff — container entry point (COS-03).
#
# Runs as root, once per container start:
#   1. prepares the persistent volume: /data/home (HOME: Claude Code config,
#      login, Telegram pairing) and /data/cos (the agent's working folder);
#   2. copies the kit's config into /data/cos (the image is the source of
#      truth: an edit made by the agent there is undone at the next start);
#   3. builds CLAUDE.md from CLAUDE.template.md and the Kebab House
#      projection of the device (GET /api/projections/claude-md);
#   4. starts cron (brief and weekly review) and Claude Code with the
#      Telegram channel in tmux, as the unprivileged `cos` user;
#   5. stays in the foreground and restarts the tmux session if it dies.
set -euo pipefail

KIT=/opt/cos
DATA="${COS_DATA:-/data}"
WORK="$DATA/cos"
export HOME="$DATA/home"
export TZ="${TZ:-Europe/Paris}"
ENV_FILE=/run/cos/env
SESSION=cos

log() { printf '[cos] %s\n' "$*"; }
fail() {
  log "ERROR: $*"
  exit 1
}

# ── 0. Required variables (names only, never values, in the logs) ─────────
[ -n "${KEBAB_MCP_URL:-}" ] || fail "KEBAB_MCP_URL is not set (https://<your-instance>/api/mcp)."
[ -n "${KEBAB_TOKEN:-}" ] || fail "KEBAB_TOKEN is not set (the device token of the chief of staff)."
[ -n "${TELEGRAM_BOT_TOKEN:-}" ] || fail "TELEGRAM_BOT_TOKEN is not set."
[ -n "${TELEGRAM_ALLOWED_USER_ID:-}" ] || fail "TELEGRAM_ALLOWED_USER_ID is not set."
if [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] && [ -z "${ANTHROPIC_API_KEY:-}" ]; then
  log "Neither CLAUDE_CODE_OAUTH_TOKEN nor ANTHROPIC_API_KEY is set: log in once inside the container (see README, plan B)."
fi

# ── 1. Volume, time zone ──────────────────────────────────────────────────
mkdir -p "$HOME" "$WORK/work" "$WORK/logs" "$WORK/.claude"
if [ -f "/usr/share/zoneinfo/$TZ" ]; then
  ln -snf "/usr/share/zoneinfo/$TZ" /etc/localtime
  printf '%s\n' "$TZ" >/etc/timezone
else
  log "Unknown time zone $TZ, keeping UTC."
fi

# ── 2. The kit's config, copied over at every start ───────────────────────
cp "$KIT/.mcp.json" "$WORK/.mcp.json"
cp "$KIT/.claude/settings.json" "$WORK/.claude/settings.json"
if [ -n "${SECOND_MCP_URL:-}" ]; then
  # Optional second MCP server (e.g. your company's): merged only when set.
  jq -s '.[0] * .[1]' "$WORK/.mcp.json" "$KIT/mcp.second-server.json" >"$WORK/.mcp.json.tmp"
  mv "$WORK/.mcp.json.tmp" "$WORK/.mcp.json"
fi

# Claude Code state: skip the first-run screens, trust /data/cos once.
STATE="$HOME/.claude.json"
[ -s "$STATE" ] || printf '{}\n' >"$STATE"
jq --arg dir "$WORK" \
  '.hasCompletedOnboarding = true
   | .projects[$dir].hasTrustDialogAccepted = true' \
  "$STATE" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  # Answer "use this API key?" in advance, the way Claude Code records it
  # when you answer it yourself (the last 20 characters of the key).
  jq --arg k "${ANTHROPIC_API_KEY: -20}" \
    '.customApiKeyResponses.approved = ((.customApiKeyResponses.approved // []) + [$k] | unique)
     | .customApiKeyResponses.rejected = ((.customApiKeyResponses.rejected // []) - [$k])' \
    "$STATE" >"$STATE.tmp" && mv "$STATE.tmp" "$STATE"
fi
chmod 0600 "$STATE"

# ── 3. Secrets for the agent's processes: tmpfs-like /run, never the volume ─
install -d -m 0700 -o cos -g cos /run/cos
: >"$ENV_FILE"
for name in HOME TZ PATH KEBAB_MCP_URL KEBAB_TOKEN TELEGRAM_BOT_TOKEN \
  TELEGRAM_ALLOWED_USER_ID CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY \
  CLAUDE_MODEL SECOND_MCP_URL SECOND_MCP_TOKEN; do
  if [ -n "${!name:-}" ]; then
    printf 'export %s=%q\n' "$name" "${!name}" >>"$ENV_FILE"
  fi
done
printf 'export COS_WORK=%q\n' "$WORK" >>"$ENV_FILE"
chown cos:cos "$ENV_FILE"
chmod 0600 "$ENV_FILE"

# ── 4. CLAUDE.md = template + the device's projection ─────────────────────
KEBAB_ORIGIN="${KEBAB_MCP_URL%/}"
KEBAB_ORIGIN="${KEBAB_ORIGIN%/api/mcp}"
PROJECTION="$(mktemp)"
# The token goes through a curl config on stdin, never on the command line.
if printf 'header = "Authorization: Bearer %s"\n' "$KEBAB_TOKEN" |
  curl -fsS --max-time 20 -K - -o "$PROJECTION" "$KEBAB_ORIGIN/api/projections/claude-md"; then
  awk -v file="$PROJECTION" '
    $0 == "{{KEBAB_PROJECTION}}" { while ((getline line < file) > 0) print line; next }
    { print }
  ' "$KIT/CLAUDE.template.md" >"$WORK/CLAUDE.md"
  log "CLAUDE.md built from the Kebab House projection."
elif [ -s "$WORK/CLAUDE.md" ]; then
  log "Kebab House projection unavailable: keeping the previous CLAUDE.md."
else
  sed 's/^{{KEBAB_PROJECTION}}$/Kebab House could not be reached at start. Call my_context first, and do not act before it answers./' \
    "$KIT/CLAUDE.template.md" >"$WORK/CLAUDE.md"
  log "Kebab House projection unavailable: CLAUDE.md built without it."
fi
rm -f "$PROJECTION"

# ── 5. Telegram channel plugin and its bot token ──────────────────────────
TG_DIR="$HOME/.claude/channels/telegram"
mkdir -p "$TG_DIR"
# The file /telegram:configure writes; the pairing allowlist lives next to it.
umask 077
printf 'TELEGRAM_BOT_TOKEN=%s\n' "$TELEGRAM_BOT_TOKEN" >"$TG_DIR/.env"
umask 022
chown -R cos:cos "$DATA"

as_cos() { runuser -u cos -- bash -c ". '$ENV_FILE' && cd '$WORK' && $1"; }

if ! as_cos "claude plugin list 2>/dev/null | grep -q 'telegram@claude-plugins-official'"; then
  log "Installing the Telegram channel plugin."
  as_cos "claude plugin marketplace update claude-plugins-official" ||
    as_cos "claude plugin marketplace add anthropics/claude-plugins-official" ||
    log "Could not refresh the official plugin marketplace."
  as_cos "claude plugin install telegram@claude-plugins-official" ||
    log "Plugin install failed: attach to tmux and run /plugin install telegram@claude-plugins-official."
fi

# ── 6. Cron: the brief and the weekly review (times in $TZ) ───────────────
crontab -u cos "$KIT/crontab"
cron

# ── 7. Claude Code with the Telegram channel, in tmux ─────────────────────
start_session() {
  log "Starting Claude Code with the Telegram channel (tmux session '$SESSION')."
  runuser -u cos -- tmux new-session -d -s "$SESSION" -c "$WORK" \
    "bash -c '. $ENV_FILE && exec claude --channels plugin:telegram@claude-plugins-official --permission-mode dontAsk --model \"\${CLAUDE_MODEL:-sonnet}\"'"
}

start_session
while true; do
  sleep 30
  if ! runuser -u cos -- tmux has-session -t "$SESSION" 2>/dev/null; then
    log "The tmux session ended: restarting it."
    start_session
  fi
done
