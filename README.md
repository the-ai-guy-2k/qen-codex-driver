# QEN-Codex Driver

The driver that lets the QEN drive Codex one ACI at a time. Part of
[Nebula](https://github.com/the-ai-guy-2k/taig-thesis) — an operating system
for AI operations.

The loop: Operator decides → QEN breaks a GVCA into ACIs → this driver hands
one ACI to Codex → tests prove it → the repo holds it → Droplet serves it.
Codex is never handed the whole build. The next ACI runs only after the
previous one is verified. Every ACI, response, and verification is written
to `aci-history/` — that folder is the audit trail.

> **Status:** v0.1.0 — scaffold. The driver core lands on `driver-core`.
> The live end-to-end smoke test is pending the API key (see below).

## Install

```bash
npm install -g qen-codex-driver
# or, from a checkout:
npm ci && npm run build
```

Requires Node.js 18+ and the `codex` CLI (installed automatically as the
SDK's companion — the SDK spawns it).

## The API key

The driver needs a Codex API key to make live calls. It comes from the
environment — never from chat, never from the repo, never printed or logged:

```bash
export CODEX_API_KEY="..."   # preferred
# OPENAI_API_KEY is accepted as a fallback
```

Without a key, every command that would call Codex fails clean with a
"key missing" message and exit code 2. No crash, no faked result.

## Use

```bash
# Run one ACI (JSON file: id, title, prompt, repo, baseBranch, verifySteps)
qen-codex run --aci ./aci-001.json --repo /path/to/project

# Mark the run verified (or failed) — the gate for the next ACI
qen-codex verify --aci aci-001 --pass --note "Files exist, tests green"
qen-codex verify --aci aci-001 --fail --note "Wrong file, see note"

# Re-run a failed ACI with a fix prompt
qen-codex fix --aci aci-001 --note "Use src/auth.ts, not src/login.ts"

# Show the state of every ACI
qen-codex status --repo /path/to/project

# Validate everything without calling Codex
qen-codex run --aci ./aci-001.json --repo /path/to/project --dry-run
```

## The verify gate

`run` refuses while any earlier ACI is `awaiting-verification` or `failed`.
Fix the failed one (`fix`) or verify the waiting one (`verify --pass`) first.
That is the whole discipline: one step at a time, verified before the next
one moves.

## The audit trail

In the target repo, the driver writes:

```
aci-history/
  aci-001.md           # the ACI, in full
  aci-001-response.md  # Codex's response + token usage, per attempt
  aci-001-verify.md    # pass/fail, what was checked, by whom
```

One ACI, one response. No ACI, no response. Open the folder and the method
is visible.

## Configuration

| Variable | What it does |
| --- | --- |
| `CODEX_API_KEY` | Codex API key (preferred). |
| `OPENAI_API_KEY` | Fallback if `CODEX_API_KEY` is unset. |
| `QEN_CODEX_MODEL` | Model override. Default: the CLI default. Never `gpt-5*` — GPT-5 is deprecated and shuts down Dec 11, 2026; the driver refuses it. |
| `QEN_CODEX_MOCK` | `1` = use the mock transport (tests / dry runs without a key). |
| `QEN_VERIFIER` | Name recorded on verifications. Default: `operator`. |

## Development

```bash
npm ci
npm run build
npm test
```

## License

MIT.
