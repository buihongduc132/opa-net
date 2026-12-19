/** tool_call hook registration flag. Own module so index.ts never imports runtime-self-check.ts (import cycle breaks pi 1.0 loader). */
let hookRegistered = false;

/** Called by the extension loader after registerToolCallEvent succeeds. */
export function markHookRegistered(): void {
  hookRegistered = true;
}

/** Test-only reset so each test starts from clean module state (A4 macos flake). */
export function __resetHookRegistrationForTest(): void {
  hookRegistered = false;
}

/** True once the loader has registered the tool_call hook. */
export function isHookRegistered(): boolean {
  return hookRegistered;
}
