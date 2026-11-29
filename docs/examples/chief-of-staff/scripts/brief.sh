#!/usr/bin/env bash
# Kebab House chief of staff — one unattended ritual, sent to Telegram (COS-03, COS-04).
#
#   scripts/brief.sh           # the daily brief (cron: every day at 09:00)
#   scripts/brief.sh review    # the weekly review (cron: Monday at 09:30)
#
# Runs `claude -p` once in /data/cos with the same MCP servers and
# permissions as the live session (dontAsk: anything not allowed is
# refused, nobody is asked), then sends its answer to
# TELEGRAM_ALLOWED_USER_ID through the Telegram Bot API.
#
# The ritual itself is a Kebab House skill (chief-of-staff-brief /
# chief-of-staff-review, from the ritual templates): `claude -p` does not
# load MCP skills natively, so the prompt asks for skill_load.
set -euo pipefail

ENV_FILE="${COS_ENV_FILE:-/run/cos/env}"
# shellcheck source=/dev/null
[ -r "$ENV_FILE" ] && . "$ENV_FILE"

: "${TELEGRAM_BOT_TOKEN:?TELEGRAM_BOT_TOKEN is not set}"
: "${TELEGRAM_ALLOWED_USER_ID:?TELEGRAM_ALLOWED_USER_ID is not set}"
WORK="${COS_WORK:-/data/cos}"
MODEL="${CLAUDE_MODEL:-sonnet}"

case "${1:-brief}" in
  brief) skill="chief-of-staff-brief" ;;
  review) skill="chief-of-staff-review" ;;
  *)
    echo "usage: $0 [brief|review]" >&2
    exit 2
    ;;
esac

prompt="Run the Kebab House skill \"$skill\": load it with the skill_load tool of the kebab MCP server and follow it exactly. \
Answer with the final message only, in plain text. \
If skill_load cannot find it, answer exactly: The $skill skill is not installed. Install it in Kebab House → Skills → Templates."

cd "$WORK"
if ! out="$(timeout 900 claude -p "$prompt" --permission-mode dontAsk --model "$MODEL" --output-format text 2>>"$WORK/logs/claude-p.log")"; then
  out="The $skill ritual did not run: Claude Code exited with an error. See logs/claude-p.log in the container."
fi
[ -n "$out" ] || out="The $skill ritual returned nothing."

# Telegram limit: 4096 characters per message.
text="${out:0:4000}"

# The bot token goes through a curl config on stdin, never on the command line.
printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" |
  curl -fsS --max-time 30 -K - \
    --data-urlencode "chat_id=$TELEGRAM_ALLOWED_USER_ID" \
    --data-urlencode "text=$text" \
    -o /dev/null

echo "[cos] $(date -Iseconds) $skill sent to Telegram (${#text} characters)."
