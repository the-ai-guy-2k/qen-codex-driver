/**
 * Errors with a stable code and an exit code. The CLI prints only
 * `message` — never a key, never a stack.
 */
export class DriverError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** Process exit code: 1 = run failed, 2 = usage/config error. */
    public readonly exitCode: 1 | 2 = 1,
  ) {
    super(message);
    this.name = "DriverError";
  }
}

export function keyMissingError(): DriverError {
  return new DriverError(
    "KEY_MISSING",
    "No Codex API key configured. Set CODEX_API_KEY (via the Secure Vault " +
      "flow) or run with --mock for testing. The driver makes no live calls without a key.",
    2,
  );
}

export function gateBlockedError(blockingId: string, status: string): DriverError {
  return new DriverError(
    "GATE_BLOCKED",
    `Verify gate: ${blockingId} is ${status}. Verify it (--pass) or fix it ` +
      `before the next ACI runs. One step at a time, verified before the next one moves.`,
    1,
  );
}

export function modelRefusedError(model: string): DriverError {
  return new DriverError(
    "MODEL_REFUSED",
    `Model "${model}" is refused: GPT-5 is deprecated and shuts down ` +
      `Dec 11, 2026. Set QEN_CODEX_MODEL to a supported model (e.g. gpt-6.2-sol) or leave it unset for the CLI default.`,
    2,
  );
}
