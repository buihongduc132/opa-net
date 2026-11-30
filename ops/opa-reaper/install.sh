#!/usr/bin/env bash
# Install opa-reaper as a systemd --user timer on each HOST (none = local). Idempotent.
# Usage: ops/opa-reaper/install.sh [host...]
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
HOST=""
run() { if [[ -n "$HOST" ]]; then ssh "$HOST" "$1"; else bash -c "$1"; fi; }
install_one() {
  HOST="$1"
  run 'mkdir -p ~/.local/bin ~/.config/systemd/user'
  run 'cat > ~/.local/bin/opa-reaper && chmod +x ~/.local/bin/opa-reaper' < "$DIR/opa-reaper.sh"
  run 'cat > ~/.config/systemd/user/opa-reaper.service' < "$DIR/opa-reaper.service"
  run 'cat > ~/.config/systemd/user/opa-reaper.timer' < "$DIR/opa-reaper.timer"
  run 'systemctl --user daemon-reload && systemctl --user enable --now opa-reaper.timer >/dev/null 2>&1; systemctl --user is-active opa-reaper.timer'
}
if (( $# == 0 )); then install_one ""; else for h in "$@"; do echo "== $h"; install_one "$h"; done; fi
