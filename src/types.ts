/**
 * Core types for the QEN-Codex driver.
 *
 * An ACI is one executable step the QEN breaks a GVCA into. The driver hands
 * one ACI at a time to Codex, records the run, and refuses the next ACI until
 * the previous one is verified. The audit trail (aci-history/) is the proof.
 */

export type AciStatus =
  | "pending"
  | "running"
  | "awaiting-verification"
  | "verified"
  | "failed";

/** One ACI, as the QEN writes it. Machine format is JSON. */
export interface Aci {
  /** e.g. "aci-001". */
  id: string;
  title: string;
  /** The full instruction handed to Codex, in full. */
  prompt: string;
  /** Absolute path of the repo the work lands in. */
  repo: string;
  baseBranch: string;
  /** The checkable steps the verifier runs. */
  verifySteps: string[];
}

/** Token usage for one turn, as the SDK reports it. */
export interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}

/** One completed Codex turn. */
export interface TurnResult {
  finalResponse: string;
  /** Raw thread items, as the SDK returns them. */
  items: unknown[];
  usage: Usage | null;
}

export interface Attempt {
  n: number;
  kind: "run" | "fix";
  startedAt: string;
  finishedAt: string;
  usage: Usage | null;
  /** Path of the response file for this attempt, relative to the repo. */
  responsePath: string;
  /** The prompt actually sent (ACI prompt, plus fix notes on a fix). */
  promptSent: string;
}

export interface Verification {
  at: string;
  result: "pass" | "fail";
  note?: string;
  by: string;
}

export interface AciRecord {
  aci: Aci;
  status: AciStatus;
  attempts: Attempt[];
  verifications: Verification[];
}

/** The driver's state file: `.qen-driver/state.json` in the target repo. */
export interface DriverState {
  version: 1;
  /** ACI ids in the order they were first run. The gate walks this order. */
  order: string[];
  acis: Record<string, AciRecord>;
}

export function emptyState(): DriverState {
  return { version: 1, order: [], acis: {} };
}

/** ACI ids are strict: aci-001, aci-002, ... */
export const ACI_ID_RE = /^aci-\d{3}$/;

export function validateAci(raw: unknown): Aci {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("ACI file must contain a JSON object.");
  }
  const o = raw as Record<string, unknown>;
  const fail = (m: string) => {
    throw new Error(`Invalid ACI: ${m}`);
  };
  if (typeof o.id !== "string" || !ACI_ID_RE.test(o.id)) {
    fail('id must look like "aci-001".');
  }
  if (typeof o.title !== "string" || o.title.trim() === "") {
    fail("title must be a non-empty string.");
  }
  if (typeof o.prompt !== "string" || o.prompt.trim() === "") {
    fail("prompt must be a non-empty string.");
  }
  if (typeof o.repo !== "string" || o.repo.trim() === "") {
    fail("repo must be a non-empty absolute path.");
  }
  if (typeof o.baseBranch !== "string" || o.baseBranch.trim() === "") {
    fail("baseBranch must be a non-empty string.");
  }
  if (
    !Array.isArray(o.verifySteps) ||
    o.verifySteps.length === 0 ||
    o.verifySteps.some((s) => typeof s !== "string" || s.trim() === "")
  ) {
    fail("verifySteps must be a non-empty array of non-empty strings.");
  }
  return o as unknown as Aci;
}
