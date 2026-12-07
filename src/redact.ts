/**
 * Redaction. The API key must never appear in logs, output, state files, or
 * the audit trail. Every string the driver prints or writes passes through
 * `redact()` with the configured secrets.
 */

/** Anything that looks like an OpenAI-style key: sk- + 20 or more chars. */
const KEY_LIKE_RE = /sk-[A-Za-z0-9_\-]{20,}/g;

/** Anything that looks like a GitHub token: ghp_/gho_/github_pat_ + chars. */
const GH_TOKEN_RE = /(?:ghp_|gho_|github_pat_)[A-Za-z0-9_]+/g;

export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 8) {
      out = out.split(s).join("[REDACTED]");
    }
  }
  out = out.replace(KEY_LIKE_RE, "[REDACTED]");
  out = out.replace(GH_TOKEN_RE, "[REDACTED]");
  return out;
}

/** Assert a blob of text contains none of the secrets. Throws on a leak. */
export function assertNoSecrets(text: string, secrets: string[]): void {
  for (const s of secrets) {
    if (s && s.length >= 8 && text.includes(s)) {
      throw new Error("Refusing to write output that contains a secret.");
    }
  }
}
