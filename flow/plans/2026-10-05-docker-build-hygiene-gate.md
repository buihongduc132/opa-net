# Plan — Host-wide OPA gate against non-cache / no-cleanup docker builds

> Plan ID: `docker-build-hygiene-gate`
> Created: 2026-10-05 · Origin: Slack `C0C2LARHSM6` thread `1791164468.405229`
> Location: `opa-net/flow/plans/2026-10-05-docker-build-hygiene-gate.md`
> Status: todo · Handoff: coder (opa-net rules) + devops (wiring) + noco-mesh-infra (daemon/reaper)
> Effort: ~1.5 days senior. Under the 8h/7d split threshold.

## Origin (verbatim)

> how do we be able to have opa gate host wide that to prevent these kind of: non-cache , no-cleanup docker build ?
>
> How to be able to preven this kind of poorly cleanup / approach for the building process ;

## References

- `opa-net/flow/plans/2026-10-03-universal-shell-gate.md` — the PATH-shim enforcement wall (P0–P7). This plan = the docker-rule layer on top of it.
- `noco-mesh-infra/flow/plans/docker-disk-gate.md` — image-GC gate + cache survival. **Status: TODO, not implemented** (`scripts/docker-image-gc.sh` and `services/periodic/docker-image-gc/` do not exist; `daemon.json` still `minFreeSpace: 100GB`).
- `noco-mesh-infra/flow/intentions/2026-09-24_docker-disk-gate-build-cache.md` — verbatim 2026-09-24 intention (same defect class).
- `bhd-metal-ops/flow/findings/2026-10-05_host-disk-hammer-census.md` (commit 21b6ed7) — host census.
- `opa-net/flow/plans/gate-home-wide-find-grep.md`, `ban-shallow-heavy-scan.md` — precedent: rule + shim + regression tests + health digest re-pin.

## Bottom line

The wall already exists; the gate is **blind** and the offenders are **outside it**.
Two invocation-shaped defects are gateable; the rest are config- and crash-loop-shaped
and no command gate can prevent them. Plan = 3 gateable rules + 4 non-gate fixes.

## Measured state (2026-10-05, bhd-main2)

### The wall is real
- Shim dir `/opt/opa-gate/bin` prepended in: `/etc/environment`, `/etc/profile.d/opa-gate.sh`, `/etc/bash.bashrc`, `/etc/zsh/zshenv`, `/etc/sudoers.d/opa-gate` (`secure_path`), `/etc/systemd/system.conf.d/10-opa-gate.conf`, `/etc/systemd/user.conf.d/10-opa-gate.conf`, `/etc/tmux.conf`, `/etc/crontab`.
- Proof: `bash -lc 'echo $PATH'` → `/opt/opa-gate/bin` first. `PATH=/opt/opa-gate/bin:$PATH git stash pop` → `BLOCKED: git stash pop (rule: block-git-stash-mutations)`.

### Hole 1 — the offenders run outside the wall
- 48 `hermes-gateway-*.service` units; **0** carry `/opt/opa-gate/bin` in `Environment="PATH=..."` (their explicit `Environment=` overrides `user.conf` `DefaultEnvironment`).
- Current agent session `PATH` = `/mnt/sata-240b/trees/hermes/hermes-agent/venv/bin:...:/usr/bin:...` → `command -v docker` = **`/usr/bin/docker`**.
- Consequence: every agent-issued `docker …` bypasses the gate. The gate has never seen the builds that fill the disk.

### Hole 2 — zero rules for the build-prune class
Engine probe (`/opt/opa-gate/engine/bin/pi-opa-net eval "<cmd>" --json`), all `decision=allow, reasons=[]`:

| Command | Verdict today |
|---|---|
| `docker build -t x .` | allow |
| `docker build --no-cache -t x .` | allow |
| `docker build --pull -t x .` | allow |
| `docker compose build --no-cache` | allow |
| `docker builder prune --keep-storage 1GB` | allow |
| `docker buildx prune -af` | allow |
| `docker image prune -af --filter until=1h` | allow |
| `docker system prune -af --volumes` | allow |
| `docker volume prune -f` | deny `block-docker-volume-rm-prune` (only existing rule) |

Policy file has GROUP B (docker subcommands: stop/kill/rm/restart/exec/update/rename) and GROUP C (compose carve-outs); **no `build`, `builder`, `buildx`, `image`, `system` coverage**.

### Hole 3 — the actual bleed is not command-shaped
1. `/etc/docker/daemon.json` → `builder.gc.policy[].minFreeSpace: "100GB"` on a **164 GB** data-root (`/mnt/sata-docker`, 95–96% used). Unsatisfiable → BuildKit emergency-GCs the cache on every build → every build is cold.
2. `/etc/cron.d/docker-prune` (daily) → `docker builder prune --keep-storage 15GB --force` + `docker image prune --filter until=168h`. Wipes the very cache item 1 needs. No volume, container, per-commit-tag, or registry reaper.
3. Nomad job `sergnx` (SearxNG): `force_pull: true` on a directory-mount crash-loop, 943 restarts on the current alloc (~18s cycle) → **16,590** volumes (16,584 dangling), `dockerd` ~400% CPU. (Volume count grew 16,460 → 16,590 within one session.)
4. Consequence measured: `Build Cache 12.45 GB / 0 B reclaimable`, images 84.54 GB, `/` 98% (23 GB free), `/mnt/sata-docker` 95%.
5. Gate's own log, same defect class: `/var/log/opa-gate/audit.jsonl` = **495 MB** growing ~55 MB/h; `opa_gate_log_cap.py` **cannot rotate** — it runs as `User=bhd` (health unit) while the log is `root:root 0640`. Failure point (verifier-corrected): `os.getsize()` **succeeds**; the `open(path,'r+b')` raises `PermissionError [Errno 13]` → `rotate_log` returns early → script prints `"within size cap or absent"` exit 0. logrotate (daily, copytruncate) is the only bound.

> Measurement note (state drift, disclosed): the census figures above are from 09:20. During claim-verification probing at 09:35, two commands in the probe set (`docker system prune -af`, `docker image prune -af`) **executed as real prunes** because they were run unprefixed — images fell 84.54 → 59.78 GB and `/mnt/sata-docker` 95% → **80%** (32 GB free). Real side effect of read-intended probing; `docker volume prune` was correctly denied by the gate so the 16,634 dangling volumes remain. `/` is still 98%.

## Design ruling (locked; no user tie)

- **R1** The gate blocks the **cache-busting invocation**, never `docker build` itself. A build is legitimate; `--no-cache` / `--pull` / `--force-rebuild` on a cache-eligible build is the defect. Blanket-deny on build would be theater that gets unlocked daily.
- **R2** The gate blocks the **unbounded-destroy invocation** (`builder|buildx prune` without a storage bound, `system prune`, `image prune -a` without an `until=` bound, `compose build --no-cache`). Bounded prune (`--keep-storage`/`until=`) stays allowed — that is the *correct* behavior, gate must not punish it.
- **R3** Config-shaped leaks (daemon.json, cron prune) and crash-loop-shaped leaks (`sergnx force_pull`) are **NOT gateable**. Fix at source (native config + Nomad jobspec) — a rule cannot see them.
- **R4** Enforcement reaches agents only if the shim is in **their** PATH. Without S1, S2/S3 are theater (SOUL anti-theater: a check that cannot block the failure is deleted, not fixed).
- **R5** Fix the cache first (S4) — it is the load-bearing change. With cache alive, every build is incremental and the gate becomes a guardrail, not the load-bearing fix.
- **R6** One GC actor. Existing crons prune (docker-prune) + the planned `docker-image-gc` + `disk-clean-periodic` must not both delete — collapse to one owner (see S5).

## Steps

### S1 — Close the agent-PATH hole · devops · 2h
- Action: stop `Environment="PATH=…"` in the Hermes gateway units from discarding the shim. Per profile unit, prepend `/opt/opa-gate/bin` to the explicit `Environment="PATH=…"` line (48 units, generated from `hermes-configuration/profiles/*/config.yaml` — fix at the generator, not the 48 files). Do **not** touch `systemd-journald`/`dockerd`/`nomad` live (bhd-metal-ops hard gate).
- Verify (read-back, not a report): `tr '\0' '\n' < /proc/<gateway-pid>/environ | grep ^PATH` shows `/opt/opa-gate/bin`; then from inside an agent session `command -v docker` → `/opt/opa-gate/bin/docker`.
- Acceptance: ≥1 gateway per profile has shim-first PATH; count of units lacking it drops from 48 to 0.

### S2 — Docker build-hygiene rules in `policy/safety.rego` · coder · 3h
- Action: add GROUP M (docker build/prune hygiene). Deny set (R1/R2):
  - `docker build|buildx build|compose build` with any of `--no-cache`, `--pull`, `--no-cache-filter` → deny, message names the alternative (drop the flag; BuildKit caches by content).
  - `docker compose build --no-cache` → deny (same rule family).
  - `docker builder prune` / `docker buildx prune` **without** `--keep-storage`/`--max-used-space`/`--reserved-space` → deny.
  - `docker system prune` → deny (supersedes `docker image/container/network prune -a`; the codified GC owns this).
  - `docker image prune -a` **without** `--filter until=` → deny; with `until=` → allow.
  - Keep `docker volume prune` deny (existing `block-docker-volume-rm-prune`).
- Action: 6 new rule_ids in `src/rules/catalog.ts`, one per deny (LD-L1 per-rule unlock keys; no god-key). Regression fixtures in `tests/unit/rules/catalog-parity.test.ts` + `tests/e2e/` for each row of the Hole-2 table (RED→GREEN).
- Verify: `pi-opa-net eval` for all 9 Hole-2 rows flips exactly as specified; `bun test` green; `bun run typecheck` 0.
- Acceptance: `--no-cache` → deny; `--pull` → deny; bare `builder prune` → deny; `builder prune --keep-storage 15GB` → allow; `image prune --filter until=168h` → allow. Unlock key minted per rule works (`OPA_UNLOCK_KEYS`).

### S3 — Deploy rules + shim, re-pin health digest · devops · 1h
- Action: follow `2026-10-03-universal-shell-gate.md` P0–P4 (engine unbrick → populate → wiring → boot-safety). Policy digest changes → update `PINNED_RULEBOOK_DIGEST` in `/opt/opa-gate/scripts/opa-gate-health` in the same commit.
- Verify: `opa-gate-health` status `healthy` with new `rulebook_digest` == `policy_digest` (currently `dadd508e0518`); `systemd-analyze verify` exit 0 on populate/health units; boot-critical path unchanged.
- Acceptance: health green on the new digest; a shim-invoked `docker build --no-cache` exits 2 with the rule_id on stderr.

### S4 — Kill the cache wipe (the load-bearing fix) · devops · 1h + restart window
- Action (in `noco-mesh-infra`): `/etc/docker/daemon.json` → `builder.gc` `minFreeSpace` `100GB` → `15GB`, `reservedSpace` `10GB`, `maxUsedSpace` `20GB` (reachable on a 164 GB data-root). Remove `/etc/cron.d/docker-prune` (its builder prune is the second wipe). Both are codified config, not ad-hoc.
- Constraint: `daemon.json` change needs one `dockerd` restart → **maintenance window, human-approved current turn** (41 containers restart; bhd-metal-ops hard gate bans live restart under load).
- Verify: no restart needed to observe cache survival — after the window, two consecutive no-change builds: `docker images --format '{{.ID}}' omniroute:web` unchanged and `docker buildx du` grows/then-stabilizes rather than returning to 0. Read-back: `docker build --progress=plain` shows `CACHED` on every layer of an unchanged build.
- Acceptance: **build with no source change = all layers CACHED, image digest identical, zero new GB** — this single measurement is the DOD for "non-cache build" prevention.

### S5 — One GC actor + the missing reapers · devops · 3h
- Action: implement `noco-mesh-infra/flow/plans/docker-disk-gate.md` as written (it is still TODO): `scripts/docker-image-gc.sh` (>90% on the data-root mount → delete `floor(0.3×N)` images with zero container refs, oldest-first, dry-run default, `--execute` explicit, ledger, flock, MAX_ITER) + `services/periodic/docker-image-gc/` hourly Nomad job. Add the missing reapers to the same actor: volume (`docker volume prune` filtered), container (`until=24h`), local registry `bin/registry garbage-collect`, per-commit tag age cap.
- Constraint: single owner — delete `/etc/cron.d/docker-prune` (S4) and narrow `disk-clean.sh`'s unconditional `docker image prune -f` to report-only so two actors never race (LESSON: `ci-docker-gc` infinite loop on in-use image).
- Verify: dry-run on current live state lists the ranked targets from the census; `--execute` on a synthetic >90% fixture deletes only zero-ref oldest-first; `flock` blocks a concurrent run; ledger line appended.
- Acceptance: after first live run, `docker system df` reclaimable drops and `df /mnt/sata-docker` < 90%, with before/after captured.

### S6 — Structural prevention (repo + Nomad) · devops · 2h
- Action: (a) repo lint gate: fail any commit/CI step that adds `--no-cache` / `--pull` to a `docker build` in `beet-orches/**/ci-local.sh`, `.gitlab-ci-local.yml`, `omni-configuration/scripts/remote-deploy.sh` (currently 241 worktree copies of `ci-local.sh` carry the same unconditional build) — the gate catches the agent, the lint catches the next script; (b) Nomad `sergnx`: `force_pull` → `false`, fix the directory-vs-file mounts so the crash-loop stops (root cause of 16,590 volumes and 400% `dockerd`).
- Verify: `grep -c -- '--no-cache' <files>` → 0; `nomad job status sergnx` restarts stop incrementing over 10 min; `docker volume ls -q | wc -l` stops growing.
- Acceptance: volume count flat over 10 min; no `--no-cache` in any tracked build path.

### S7 — Fix the gate's own log (same defect class) · devops · 1h
- Action: `/opt/opa-gate/scripts/opa_gate_log_cap.py` runs as `bhd` but the log is `root:root 0640` → `getsize` works, `open(path,'r+b')` raises `PermissionError` → cap is a no-op (495 MB and growing ~55 MB/h). Fix the ownership/privilege path (run the cap via the existing `sudo -n /opt/opa-gate/scripts/opa-gate-audit-append` seam, or chown log `bhd` / `0640 root:opa-gate` with `bhd` in the group). Then raise the cap config deliberately (1 day of writes ≈ 1.3 GB on `/`).
- Verify (read-back, not a script printing "clean"): truncate the live log once, then `stat -c %s /var/log/opa-gate/audit.jsonl` after 1h is < cap. Also `tail -c 4MB audit.jsonl | grep -c fast-path` shows the flood source (`readlink` 4722 + `git` 3288 of last 4 MB are fast-path lines) — decide whether fast-path lines should be audited at all (they are the volume).
- Acceptance: log size bounded by logrotate AND the cap; `df /` shows `/var/log/opa-gate` a bounded consumer.

## Coverage-gap scan (what this plan does NOT prevent)

- An agent with `sudo -n` (NOPASSWD ALL for `bhd`) can call `/usr/bin/docker` by absolute path — `secure_path` shim does not apply. Residual, documented in `2026-10-03-universal-shell-gate.md` P5. Not fixable by PATH; needs a docker authz plugin or removing NOPASSWD ALL (out of scope here; flagged).
- `docker buildx` builders other than `default` (11 exist: backend, chat-stack, infra, noco-mesh, …) own their own cache and are not covered by daemon.json `builder.gc`. Follow-up, not in this plan.
- Remote builds (GitLab CI on another host) — out of scope.
- No rule can see a bind-mounted dir that grows (`omni-configuration/data` = 26 GB SQLite/WAL/backups on `/`). Adjacent, separate plan.

## DOD

- [ ] `docker build --no-cache|--pull` denied by the gate from **inside an agent session** (S1+S2+S3) — read-back: exit 2 + rule_id
- [ ] `builder|buildx prune` unbounded denied, bounded allowed (S2)
- [ ] unchanged-source build = all layers CACHED, digest identical, 0 new GB (S4) — read-back of real `docker build` output
- [ ] `docker system df` reclaimable driven down + `df /mnt/sata-docker` < 90% by ONE codified actor (S5)
- [ ] `sergnx` volume growth stopped; no `--no-cache` in tracked build scripts (S6)
- [ ] audit.jsonl bounded (S7)

## Overlap / dependency callouts

- **Supersedes nothing.** Extends `2026-10-03-universal-shell-gate.md` (which P0–P7 must land first — S1/S3 depend on its wiring).
- **Depends on** `noco-mesh-infra/flow/plans/docker-disk-gate.md` (S5 = implement it as-is; do not fork a second GC script).
- **Overlaps** `disk-clean-periodic` (existing daily image prune) — resolved by R6/S5 single-owner rule.
- **Overlaps** `bhd-metal-ops` daemon.json ownership — S4 must be codified where the daemon config is owned (ansible/prompts), not hand-edited.

## Verification (per SOUL anti-theater)

No step is accepted on a self-generated "clean"/GREEN verdict. Every acceptance above is a
direct read-back: engine eval exit code, `docker build` `CACHED` lines, `df`, `docker system df`,
`/proc/<pid>/environ`, `stat -c %s`. A gate that cannot BLOCK is deleted, not fixed — S1 must land
before S2/S3 count as delivered.
