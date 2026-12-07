/**
 * Configuration, all from the environment. The key is never read from a
 * file, never written anywhere, and never printed.
 */
import { keyMissingError, modelRefusedError } from "./errors.js";

export interface DriverConfig {
  /** Resolved key, or undefined when none is configured. */
  apiKey?: string;
  /** Model override, or undefined for the CLI default. */
  model?: string;
  /** True when QEN_CODEX_MOCK=1. Mock transport, no live calls, no key needed. */
  mock: boolean;
  /** Name recorded on verifications. */
  verifier: string;
}

/**
 * GPT-5 is deprecated and shuts down Dec 11, 2026. The driver refuses it
 * outright — a build that hardcodes a dead model is a build that drifts.
 */
export function assertModelAllowed(model?: string): void {
  if (!model) return;
  const m = model.trim().toLowerCase();
  if (m === "gpt-5" || m.startsWith("gpt-5-") || m.startsWith("gpt-5.")) {
    throw modelRefusedError(model);
  }
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): DriverConfig {
  const apiKey = env.CODEX_API_KEY || env.OPENAI_API_KEY || undefined;
  const model = env.QEN_CODEX_MODEL?.trim() || undefined;
  assertModelAllowed(model);
  return {
    apiKey,
    model,
    mock: env.QEN_CODEX_MOCK === "1",
    verifier: env.QEN_VERIFIER?.trim() || "operator",
  };
}

/** The key a live run needs, or a clean KEY_MISSING error. */
export function requireApiKey(config: DriverConfig): string {
  if (!config.apiKey) throw keyMissingError();
  return config.apiKey;
}
