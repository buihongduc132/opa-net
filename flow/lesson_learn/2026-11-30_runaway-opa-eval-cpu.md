# 2026-11-30 — runaway `opa eval` burning a full core for 23–46h

## Symptom
bhd-main4 audit: two "OPA policy evaluation" PIDs (2430943, 1653388) at ~95–98% lifetime CPU, 23h / 46h runtime.
PIDs already exited when investigated → exact argv/caller NOT VERIFIED.

## Facts
- opa-net policy is cheap: 400-arg inputs across 13 programs eval in ~20 ms → not this policy's own cost.
- Many OPA callers exist on the fleet (pi-opa-net extension, diskbox gate, gc formula policy, git-guard, hermes, omni deploy policies).
- Caller-side timeouts (Node `execFile timeout`, Python `subprocess timeout`) do NOT protect when the parent dies first → orphaned opa runs unbounded.

## Fix
1. `ops/opa-reaper/` — systemd --user timer (every 1 min) kills any one-shot `opa` (not `run`/`server`) older than 90 s. Caller-agnostic. Installed: bhd-main2, bhd-main4 (`ops/opa-reaper/install.sh <host>`).
2. `OpaCliEngine` runs opa under `prlimit --cpu=<timeout+1s>` (kernel RLIMIT_CPU, survives parent death) + `killSignal: SIGKILL`.

## Rule
Every subprocess gate MUST be bounded by something the child itself carries (RLIMIT_CPU / `timeout` wrapper), not only by the parent's timer.

## Follow-up 2026-12-01 — what our side actually does
- PROVEN bug: pi/hermes/zcode adapters spawned `bun bin/pi-opa-net.js eval` with NO timeout and no kill → a hung evaluator lives forever. Fixed: shared `src/util/spawnEval.ts`, SIGKILL after `PIOPANET_EVAL_TIMEOUT_MS` (default 10s). Reaper also kills `bun … pi-opa-net.js eval` >90s.
- PROVEN cost: current main splits compound commands → 1 `opa` + 1 `git` spawn PER segment (~37 ms each, linear). 2000-segment `&&` chain = ~75 s CPU. v0.6.0 (deployed on main4) does not split: constant ~0.35 s.
- NOT reproduced: any input making `opa eval` itself spin. 3.6 MB / 100k-arg inputs eval in ≤0.08 s against both policy versions.
- Still unknown: exact argv of PIDs 2430943 / 1653388.
