#!/usr/bin/env bash
# Kill runaway one-shot `opa` processes (eval/test/check/...) older than MAX_AGE seconds.
# Long-lived `opa run` / `opa server` are left alone. Caller-agnostic: catches orphans
# whose parent died before its own timeout fired.
set -euo pipefail
MAX_AGE="${OPA_REAPER_MAX_AGE:-90}"
ps -eo pid=,etimes=,user=,args= | while read -r pid age user args; do
  read -r exe sub _ <<<"$args"
  [[ "$(basename -- "$exe")" == opa ]] || continue
  case "$sub" in run|server) continue ;; esac
  (( age > MAX_AGE )) || continue
  logger -t opa-reaper "kill pid=$pid user=$user age=${age}s args=${args:0:300}" 2>/dev/null || true
  echo "opa-reaper: kill pid=$pid age=${age}s args=${args:0:300}"
  kill -KILL "$pid" 2>/dev/null || true
done
