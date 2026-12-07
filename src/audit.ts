/**
 * Audit trail writer: `aci-history/` in the target repo.
 *
 * QEN design §9: every ACI is a file, every AIW response is saved next to
 * it, every verification is saved too. One ACI, one response. No ACI, no
 * response. Open the folder and the method is visible.
 *
 * Files per ACI: aci-NNN.md, aci-NNN-response.md, aci-NNN-verify.md.
 * Attempts and verifications append as sections, so history is kept.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { Aci, Attempt, Usage, Verification } from "./types.js";
import { redact } from "./redact.js";

export const HISTORY_DIR = "aci-history";

function num(aciId: string): string {
  return aciId.replace(/^aci-/, "");
}

export function aciFile(repoDir: string, aciId: string): string {
  return path.join(repoDir, HISTORY_DIR, `aci-${num(aciId)}.md`);
}
export function responseFile(repoDir: string, aciId: string): string {
  return path.join(repoDir, HISTORY_DIR, `aci-${num(aciId)}-response.md`);
}
export function verifyFile(repoDir: string, aciId: string): string {
  return path.join(repoDir, HISTORY_DIR, `aci-${num(aciId)}-verify.md`);
}

function ensureDir(repoDir: string): void {
  fs.mkdirSync(path.join(repoDir, HISTORY_DIR), { recursive: true });
}

function usageLine(usage: Usage | null): string {
  if (!usage) return "usage: not reported";
  return (
    `usage: ${usage.inputTokens} in (${usage.cachedInputTokens} cached) / ` +
    `${usage.outputTokens} out / ${usage.reasoningOutputTokens} reasoning`
  );
}

export function writeAciFile(repoDir: string, aci: Aci, secrets: string[]): void {
  ensureDir(repoDir);
  const body = [
    `# ${aci.id} — ${aci.title}`,
    "",
    `Repo: \`${aci.repo}\` — base branch: \`${aci.baseBranch}\``,
    "",
    "## Prompt (in full)",
    "",
    aci.prompt,
    "",
    "## Verify steps",
    "",
    ...aci.verifySteps.map((s, i) => `${i + 1}. ${s}`),
    "",
  ].join("\n");
  const clean = redact(body, secrets);
  fs.writeFileSync(aciFile(repoDir, aci.id), clean, "utf-8");
}

export function appendResponse(
  repoDir: string,
  aci: Aci,
  attempt: Attempt,
  finalResponse: string,
  itemCount: number,
  secrets: string[],
): void {
  ensureDir(repoDir);
  const section = [
    `## Attempt ${attempt.n} (${attempt.kind}) — ${attempt.startedAt} → ${attempt.finishedAt}`,
    "",
    usageLine(attempt.usage),
    `items: ${itemCount}`,
    "",
    "### Final response",
    "",
    finalResponse,
    "",
  ].join("\n");
  const file = responseFile(repoDir, aci.id);
  const head = fs.existsSync(file)
    ? ""
    : `# ${aci.id} — responses\n\n`;
  fs.appendFileSync(file, redact(head + section, secrets), "utf-8");
}

export function appendVerification(
  repoDir: string,
  aci: Aci,
  verification: Verification,
  secrets: string[],
): void {
  ensureDir(repoDir);
  const section = [
    `## ${verification.at} — ${verification.result.toUpperCase()} (by ${verification.by})`,
    "",
    verification.note ? verification.note : "(no note)",
    "",
  ].join("\n");
  const file = verifyFile(repoDir, aci.id);
  const head = fs.existsSync(file)
    ? ""
    : `# ${aci.id} — verifications\n\n`;
  fs.appendFileSync(file, redact(head + section, secrets), "utf-8");
}
