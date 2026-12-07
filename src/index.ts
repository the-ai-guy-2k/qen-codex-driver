/**
 * Public API of the QEN-Codex driver. Library use: build a QenDriver with a
 * transport and run ACIs one at a time, verified before the next moves.
 */
export { QenDriver } from "./driver.js";
export type { DriverOptions, RunOutcome } from "./driver.js";
export { SdkTransport, MockTransport } from "./transport.js";
export type { CodexTransport } from "./transport.js";
export { loadConfig, requireApiKey, assertModelAllowed } from "./config.js";
export type { DriverConfig } from "./config.js";
export { DriverError } from "./errors.js";
export { redact, assertNoSecrets } from "./redact.js";
export { loadState, saveState } from "./state.js";
export type {
  Aci,
  AciRecord,
  AciStatus,
  Attempt,
  DriverState,
  TurnResult,
  Usage,
  Verification,
} from "./types.js";
export { validateAci, emptyState } from "./types.js";
