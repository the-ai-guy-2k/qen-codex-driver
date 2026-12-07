/**
 * Transports: how the driver talks to Codex.
 *
 * The real transport wraps the Codex SDK (0.174.0), which spawns the `codex`
 * CLI and exchanges JSONL over stdin/stdout. The mock transport returns
 * scripted results in order — that is what the tests run on, so no test ever
 * makes a live call or needs a key.
 */
import { Codex } from "@openai/codex-sdk";
import type { TurnResult, Usage } from "./types.js";
import { redact } from "./redact.js";

export interface CodexTransport {
  runTurn(
    prompt: string,
    opts: { workingDirectory: string },
  ): Promise<TurnResult>;
}

function toUsage(raw: {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
} | null): Usage | null {
  if (!raw) return null;
  return {
    inputTokens: raw.input_tokens,
    cachedInputTokens: raw.cached_input_tokens,
    cacheWriteInputTokens: raw.cache_write_input_tokens,
    outputTokens: raw.output_tokens,
    reasoningOutputTokens: raw.reasoning_output_tokens,
  };
}

export class SdkTransport implements CodexTransport {
  constructor(
    private readonly opts: { apiKey: string; model?: string },
  ) {}

  async runTurn(
    prompt: string,
    opts: { workingDirectory: string },
  ): Promise<TurnResult> {
    let turn;
    try {
      const codex = new Codex({ apiKey: this.opts.apiKey });
      const thread = codex.startThread({
        workingDirectory: opts.workingDirectory,
        // The model is a per-thread option in the SDK.
        ...(this.opts.model ? { model: this.opts.model } : {}),
        // A build writes inside its own workspace; approvals would hang a
        // non-interactive driver, so the run is un-gated at the CLI level.
        // The QEN verify gate — not the CLI — is what guards the next step.
        sandboxMode: "workspace-write",
        approvalPolicy: "never",
      });
      turn = await thread.run(prompt);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Unknown Codex error.";
      // The CLI can echo config in its errors. Never let a key through.
      throw new Error(`Codex run failed: ${redact(message, [this.opts.apiKey])}`);
    }
    return {
      finalResponse: turn.finalResponse,
      items: turn.items ?? [],
      usage: toUsage(turn.usage),
    };
  }
}

/** Scripted transport for tests and dry runs. Deterministic, no network. */
export class MockTransport implements CodexTransport {
  /** Every prompt received, in order. Tests assert on this. */
  public readonly prompts: string[] = [];
  /** Working directories received, in order. */
  public readonly workingDirectories: string[] = [];

  constructor(
    private readonly script: Array<{
      finalResponse: string;
      usage?: Usage | null;
      items?: unknown[];
    }> = [{ finalResponse: "mock: done" }],
  ) {}

  async runTurn(
    prompt: string,
    opts: { workingDirectory: string },
  ): Promise<TurnResult> {
    this.prompts.push(prompt);
    this.workingDirectories.push(opts.workingDirectory);
    const step = this.script[Math.min(this.prompts.length - 1, this.script.length - 1)];
    return {
      finalResponse: step.finalResponse,
      items: step.items ?? [],
      usage: step.usage ?? null,
    };
  }
}
