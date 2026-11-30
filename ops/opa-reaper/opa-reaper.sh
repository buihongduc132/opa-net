#!/usr/bin/env bash
# Kill runaway one-shot `opa` (eval/test/check/...) and `bun pi-opa-net.js eval` processes older than MAX_AGE seconds.
# Long-lived `opa run` / `opa server` are left alone. Caller-agnostic: catches orphans
# whose parent died before its own timeout fired.
set -euo pipefail
MAX_AGE="${OPA_REAPER_MAX_AGE:-90}"
{ ps -C opa -o pid=,etimes=,user=,args= || true; } | while read -r pid age user args; do
  read -r _ sub _ <<<"$args"
  case "$sub" in run|server) continue ;; esac
  (( age > MAX_AGE )) || continue
  logger -t opa-reaper "kill pid=$pid user=$user age=${age}s args=${args:0:300}" 2>/dev/null || true
  echo "opa-reaper: kill pid=$pid age=${age}s args=${args:0:300}"
  kill -KILL "$pid" 2>/dev/null || true
done

# Adapter bridge (`bun .../pi-opa-net.js eval ...`) — pre-0.8 adapters spawn it with no timeout.
{ ps -C bun -o pid=,etimes=,user=,args= || true; } | while read -r pid age user args; do
  [[ "$args" == *pi-opa-net.js\ eval* ]] || continue
  (( age > MAX_AGE )) || continue
  logger -t opa-reaper "kill pid=$pid user=$user age=${age}s args=${args:0:300}" 2>/dev/null || true
  echo "opa-reaper: kill pid=$pid age=${age}s args=${args:0:300}"
  kill -KILL "$pid" 2>/dev/null || true
done
