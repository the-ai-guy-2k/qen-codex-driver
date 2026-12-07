/**
 * The driver: one ACI at a time, verified before the next moves.
 *
 * runAci → Codex runs the turn → response + usage recorded → status
 * awaiting-verification. verifyAci records pass/fail. fixAci re-runs a
 * failed ACI with the fix notes. The gate (checkGate) refuses any run while
 * another ACI is awaiting-verification or failed.
 *
 * The driver never invents intent: every run starts from an ACI file the
 * QEN wrote. No ACI, no response.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Aci, AciRecord, DriverState, TurnResult } from "./types.js";
import { loadState, saveState } from "./state.js";
import {
  appendResponse,
  appendVerification,
  writeAciFile,
} from "./audit.js";
import type { CodexTransport } from "./transport.js";
import { DriverError, gateBlockedError } from "./errors.js";
import { assertNoSecrets, redact } from "./redact.js";

export interface DriverOptions {
  /** Absolute path of the repo the work lands in. */
  repoDir: string;
  /** Name recorded on verifications. */
  verifier: string;
  /** Secrets (the API key) — redacted from everything written or printed. */
  secrets?: string[];
}

export interface RunOutcome {
  aciId: string;
  attempt: number;
  status: "awaiting-verification";
  usage: TurnResult["usage"];
  /** Final response, redacted. */
  finalResponse: string;
}

function isGitRepo(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".git"));
}

export class QenDriver {
  constructor(
    private readonly transport: CodexTransport,
    private readonly opts: DriverOptions,
  ) {}

  private get secrets(): string[] {
    return this.opts.secrets ?? [];
  }

  /** The first ACI that blocks a new run, if any. */
  blockingAci(state: DriverState): AciRecord | undefined {
    for (const id of state.order) {
      const rec = state.acis[id];
      if (rec && (rec.status === "awaiting-verification" || rec.status === "failed")) {
        return rec;
      }
    }
    return undefined;
  }

  /** Dry-run checks only: ACI valid, repo is git, gate clear. No transport call. */
  dryRun(aci: Aci): { ok: true; blocking?: undefined } {
    this.assertGitRepo(aci.repo);
    const state = loadState(this.opts.repoDir);
    const blocking = this.blockingAci(state);
    if (blocking && !this.isSameAciFix(blocking.aci.id, blocking.status, aci.id)) {
      throw gateBlockedError(blocking.aci.id, blocking.status);
    }
    const existing = state.acis[aci.id];
    if (existing && existing.status === "verified") {
      throw new DriverError(
        "ALREADY_VERIFIED",
        `${aci.id} is already verified. A verified ACI is terminal — write a new ACI for follow-up work.`,
        1,
      );
    }
    return { ok: true };
  }

  private assertGitRepo(repoDir: string): void {
    if (!isGitRepo(repoDir)) {
      throw new DriverError(
        "NOT_A_GIT_REPO",
        `Not a git repo: ${repoDir}. Codex works inside a git repo — init one first.`,
        2,
      );
    }
  }

  /**
   * The gate's one exception: a failed ACI may be re-run (as a fix) even
   * though it is the blocking ACI — with an explicit fix note, or without
   * one (the last verification note becomes the fix prompt). Everything
   * else stays blocked until it is verified or fixed. Awaiting-verification
   * is never re-runnable — verify it first.
   */
  private isSameAciFix(
    blockingId: string,
    blockingStatus: string,
    aciId: string,
  ): boolean {
    return blockingId === aciId && blockingStatus === "failed";
  }

  async runAci(
    aci: Aci,
    opts: { dryRun?: boolean; fixNote?: string } = {},
  ): Promise<RunOutcome> {
    this.assertGitRepo(aci.repo);
    const state = loadState(this.opts.repoDir);
    const blocking = this.blockingAci(state);
    if (
      blocking &&
      !this.isSameAciFix(blocking.aci.id, blocking.status, aci.id)
    ) {
      throw gateBlockedError(blocking.aci.id, blocking.status);
    }

    let record = state.acis[aci.id];
    if (record && record.status === "verified") {
      throw new DriverError(
        "ALREADY_VERIFIED",
        `${aci.id} is already verified. A verified ACI is terminal — write a new ACI for follow-up work.`,
        1,
      );
    }
    if (record && record.status === "running") {
      throw new DriverError(
        "ALREADY_RUNNING",
        `${aci.id} is already running. Wait for it to finish before running it again.`,
        1,
      );
    }
    if (!record) {
      record = { aci, status: "pending", attempts: [], verifications: [] };
      state.acis[aci.id] = record;
      state.order.push(aci.id);
    }

    const isFix = Boolean(opts.fixNote) || record.status === "failed";
    const promptSent = isFix
      ? [
          aci.prompt,
          "",
          "---",
          "Fix note from verification — the previous attempt failed verification:",
          opts.fixNote ?? record.verifications.at(-1)?.note ?? "(no note)",
          "Fix what failed and nothing else. Do not redo what already passed.",
        ].join("\n")
      : aci.prompt;

    if (opts.dryRun) {
      return {
        aciId: aci.id,
        attempt: record.attempts.length + 1,
        status: "awaiting-verification",
        usage: null,
        finalResponse: "(dry run — no Codex call made)",
      };
    }

    // Record "running" first so a crash mid-turn leaves honest state.
    record.status = "running";
    record.aci = aci;
    saveState(this.opts.repoDir, state);
    writeAciFile(this.opts.repoDir, aci, this.secrets);

    const startedAt = new Date().toISOString();
    let result: TurnResult;
    try {
      result = await this.transport.runTurn(promptSent, {
        workingDirectory: aci.repo,
      });
    } catch (err) {
      // The run failed at the transport level. Back to pending with the
      // failure noted in the state file — the ACI itself is not "failed"
      // (that word is reserved for a failed verification).
      record.status = "pending";
      saveState(this.opts.repoDir, state);
      throw err;
    }
    const finishedAt = new Date().toISOString();

    const attemptNo = record.attempts.length + 1;
    const attempt = {
      n: attemptNo,
      kind: (isFix ? "fix" : "run") as "run" | "fix",
      startedAt,
      finishedAt,
      usage: result.usage,
      responsePath: `aci-history/aci-${aci.id.replace(/^aci-/, "")}-response.md`,
      promptSent,
    };
    // The prompt sent is part of the audit record — but a fix prompt can
    // only contain the operator's words, never a secret. Assert anyway.
    assertNoSecrets(promptSent, this.secrets);
    record.attempts.push(attempt);
    record.status = "awaiting-verification";
    saveState(this.opts.repoDir, state);
    appendResponse(
      this.opts.repoDir,
      aci,
      attempt,
      result.finalResponse,
      result.items.length,
      this.secrets,
    );

    const finalResponse = redact(result.finalResponse, this.secrets);
    return {
      aciId: aci.id,
      attempt: attemptNo,
      status: "awaiting-verification",
      usage: result.usage,
      finalResponse,
    };
  }

  verifyAci(
    aciId: string,
    result: "pass" | "fail",
    note?: string,
  ): { aciId: string; status: "verified" | "failed" } {
    const state = loadState(this.opts.repoDir);
    const record = state.acis[aciId];
    if (!record) {
      throw new DriverError(
        "UNKNOWN_ACI",
        `No such ACI in this repo's state: ${aciId}. Run it first.`,
        2,
      );
    }
    if (record.status === "verified") {
      throw new DriverError(
        "ALREADY_VERIFIED",
        `${aciId} is already verified.`,
        1,
      );
    }
    if (record.status !== "awaiting-verification") {
      throw new DriverError(
        "NOT_AWAITING_VERIFICATION",
        `${aciId} is ${record.status}, not awaiting-verification. Run it first.`,
        1,
      );
    }
    const verification = {
      at: new Date().toISOString(),
      result,
      note,
      by: this.opts.verifier,
    };
    record.verifications.push(verification);
    record.status = result === "pass" ? "verified" : "failed";
    saveState(this.opts.repoDir, state);
    appendVerification(this.opts.repoDir, record.aci, verification, this.secrets);
    return { aciId, status: record.status };
  }

  status(): DriverState {
    return loadState(this.opts.repoDir);
  }
}
