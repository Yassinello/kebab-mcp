#!/bin/sh
# Doggybrain Runner entrypoint: give /data to the unprivileged `runner`
# user, then run the supervisor as that user. Nothing here reads or prints
# a secret.
set -eu

DATA="${RUNNER_DATA_DIR:-/data}"

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  chown runner:runner "$DATA"
  chmod 0700 "$DATA"
  # Only fix what the runner owns; a large volume is not walked twice.
  for d in home claude work; do
    if [ -e "$DATA/$d" ] && [ "$(stat -c %U "$DATA/$d")" != "runner" ]; then
      chown -R runner:runner "$DATA/$d"
    fi
  done
  exec setpriv --reuid=1001 --regid=1001 --init-groups --inh-caps=-all -- "$@"
fi

exec "$@"
