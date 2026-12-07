/**
 * CLI: qen-codex run | verify | fix | status
 *
 * Exit codes: 0 = ok. 1 = run failed (gate blocked, Codex error, bad state).
 * 2 = usage/config error (missing key, bad ACI, not a git repo).
 * Output never contains a secret — every printed line is redacted.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadConfig, requireApiKey } from "./config.js";
import { QenDriver } from "./driver.js";
import { MockTransport, SdkTransport, type CodexTransport } from "./transport.js";
import { validateAci, type Aci } from "./types.js";
import { DriverError } from "./errors.js";
import { redact } from "./redact.js";

const VERSION = "0.1.0";

const HELP = `qen-codex ${VERSION} — the QEN driver for Codex. One ACI at a time, verified before the next moves.

USAGE
  qen-codex run --aci <aci.json> [--repo <dir>] [--mock] [--dry-run]
  qen-codex verify --aci <id> --pass|--fail [--note <text>] [--repo <dir>]
  qen-codex fix --aci <id> [--note <text>] [--repo <dir>] [--mock]
  qen-codex status [--repo <dir>]
  qen-codex --help | --version

COMMANDS
  run     Hand one ACI to Codex. Refuses while another ACI awaits verification
          or has failed (the verify gate). Writes aci-history/ + state.
  verify  Mark a run verified (--pass) or failed (--fail). The gate for the
          next ACI.
  fix     Re-run a failed ACI with a fix note. New attempt, same ACI.
  status  Show every ACI and its status.

OPTIONS
  --aci <file>   ACI JSON file: id, title, prompt, repo, baseBranch, verifySteps.
  --repo <dir>   Repo the work lands in. Default: current directory.
  --mock         Use the mock transport (no key, no live call). For tests.
  --dry-run      Validate ACI + gate + repo without calling Codex.
  --note <text>  Note attached to a verification or a fix.
  --pass/--fail  Verification result.

ENVIRONMENT
  CODEX_API_KEY   Codex API key (preferred). OPENAI_API_KEY is the fallback.
  QEN_CODEX_MODEL Model override. Never gpt-5* (deprecated Dec 11, 2026).
  QEN_CODEX_MOCK  Set to 1 to force the mock transport.
  QEN_VERIFIER    Name recorded on verifications. Default: operator.

EXIT CODES
  0 ok · 1 run failed (gate, Codex error, bad state) · 2 usage/config error.
`;

interface Flags {
  [key: string]: string | boolean | undefined;
}

function parseArgs(argv: string[]): { command: string; flags: Flags; positionals: string[] } {
  const positionals: string[] = [];
  const flags: Flags = {};
  let command = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (key === "pass" || key === "fail" || key === "mock" || key === "dry-run" || key === "help" || key === "version") {
        flags[key] = true;
      } else {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("--")) {
          throw new DriverError("BAD_ARGS", `Option --${key} needs a value.`, 2);
        }
        flags[key] = value;
        i++;
      }
    } else if (!command) {
      command = arg;
    } else {
      positionals.push(arg);
    }
  }
  return { command, flags, positionals };
}

function readAci(file: string): Aci {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf-8");
  } catch {
    throw new DriverError("ACI_NOT_FOUND", `Cannot read ACI file: ${file}`, 2);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DriverError("ACI_INVALID", `ACI file is not valid JSON: ${file}`, 2);
  }
  try {
    return validateAci(parsed);
  } catch (err) {
    throw new DriverError("ACI_INVALID", err instanceof Error ? err.message : "Invalid ACI.", 2);
  }
}

function resolveRepo(flags: Flags): string {
  const repo = (flags.repo as string | undefined) ?? process.cwd();
  return path.resolve(repo);
}

function buildTransport(config: ReturnType<typeof loadConfig>, flags: Flags): CodexTransport {
  if (config.mock || flags.mock) return new MockTransport();
  const apiKey = requireApiKey(config);
  return new SdkTransport({ apiKey, model: config.model });
}

async function main(argv: string[]): Promise<number> {
  const { command, flags } = parseArgs(argv);
  if (flags.help || command === "--help" || command === "-h" || command === "") {
    process.stdout.write(HELP);
    return 0;
  }
  if (flags.version || command === "--version" || command === "-v") {
    process.stdout.write(`qen-codex ${VERSION}\n`);
    return 0;
  }

  const config = loadConfig();
  const secrets = config.apiKey ? [config.apiKey] : [];
  const out = (line: string) => process.stdout.write(redact(line, secrets) + "\n");

  switch (command) {
    case "run": {
      const aciFile = flags.aci as string | undefined;
      if (!aciFile) throw new DriverError("BAD_ARGS", "run needs --aci <aci.json>.", 2);
      const aci = readAci(aciFile);
      const repoDir = resolveRepo(flags);
      // A dry run never touches the transport — it must work with no key.
      const transport = flags["dry-run"]
        ? new MockTransport()
        : buildTransport(config, flags);
      const driver = new QenDriver(transport, {
        repoDir,
        verifier: config.verifier,
        secrets,
      });
      if (flags["dry-run"]) {
        driver.dryRun(aci);
        // Key presence is reported, never the key.
        out(`dry run ok: ${aci.id} — gate clear, repo is git. key: ${config.apiKey ? "configured" : "missing"}`);
        return 0;
      }
      const outcome = await driver.runAci(aci);
      out(`${outcome.aciId} attempt ${outcome.attempt}: awaiting-verification`);
      if (outcome.usage) {
        out(`usage: ${outcome.usage.inputTokens} in / ${outcome.usage.outputTokens} out`);
      }
      out(`next: verify with "qen-codex verify --aci ${outcome.aciId} --pass|--fail"`);
      return 0;
    }
    case "verify": {
      const aciId = flags.aci as string | undefined;
      if (!aciId) throw new DriverError("BAD_ARGS", "verify needs --aci <id>.", 2);
      const pass = flags.pass === true;
      const fail = flags.fail === true;
      if (pass === fail) {
        throw new DriverError("BAD_ARGS", "verify needs exactly one of --pass or --fail.", 2);
      }
      const repoDir = resolveRepo(flags);
      const driver = new QenDriver(new MockTransport(), {
        repoDir,
        verifier: config.verifier,
        secrets,
      });
      const result = driver.verifyAci(aciId, pass ? "pass" : "fail", flags.note as string | undefined);
      out(`${result.aciId}: ${result.status}`);
      return 0;
    }
    case "fix": {
      const aciId = flags.aci as string | undefined;
      if (!aciId) throw new DriverError("BAD_ARGS", "fix needs --aci <id>.", 2);
      const repoDir = resolveRepo(flags);
      const state = new QenDriver(new MockTransport(), {
        repoDir,
        verifier: config.verifier,
        secrets,
      }).status();
      const record = state.acis[aciId];
      if (!record) throw new DriverError("UNKNOWN_ACI", `No such ACI in this repo's state: ${aciId}. Run it first.`, 2);
      if (record.status !== "failed") {
        throw new DriverError(
          "NOT_FAILED",
          `${aciId} is ${record.status}, not failed. Only a failed ACI can be fixed.`,
          1,
        );
      }
      const driver = new QenDriver(buildTransport(config, flags), {
        repoDir,
        verifier: config.verifier,
        secrets,
      });
      const outcome = await driver.runAci(record.aci, {
        fixNote: (flags.note as string | undefined) ?? record.verifications.at(-1)?.note,
      });
      out(`${outcome.aciId} fix attempt ${outcome.attempt}: awaiting-verification`);
      return 0;
    }
    case "status": {
      const repoDir = resolveRepo(flags);
      const driver = new QenDriver(new MockTransport(), {
        repoDir,
        verifier: config.verifier,
        secrets,
      });
      const state = driver.status();
      if (state.order.length === 0) {
        out("no ACIs yet");
        return 0;
      }
      for (const id of state.order) {
        const rec = state.acis[id];
        out(`${id} — ${rec.status} — ${rec.attempts.length} attempt(s), ${rec.verifications.length} verification(s)`);
      }
      return 0;
    }
    default:
      throw new DriverError("BAD_ARGS", `Unknown command: ${command}. See --help.`, 2);
  }
}

main(process.argv.slice(2))
  .then((code) => {
    process.exit(code);
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "Unknown error.";
    // Redact against any key-shaped string, even if config failed to load.
    process.stderr.write(redact(message) + "\n");
    process.exit(err instanceof DriverError ? err.exitCode : 1);
  });
