/**
 * Tests for the QEN-Codex driver. Everything here runs on the mock
 * transport — no test ever makes a live call or needs a key.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { QenDriver } from "../src/driver.js";
import { MockTransport } from "../src/transport.js";
import { loadConfig, requireApiKey } from "../src/config.js";
import { loadState } from "../src/state.js";
import type { Aci, Usage } from "../src/types.js";

const FAKE_KEY = "FAKEKEY-7f3a9c1e5b8d2f6a4c0e9b7a5d3f1";
const USAGE: Usage = {
  inputTokens: 100,
  cachedInputTokens: 20,
  cacheWriteInputTokens: 5,
  outputTokens: 50,
  reasoningOutputTokens: 10,
};

function tmpGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qen-driver-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@test.test"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "test"], { cwd: dir });
  return dir;
}

function makeAci(repo: string, id = "aci-001", title = "Test ACI"): Aci {
  return {
    id,
    title,
    prompt: `Do the test thing for ${id}.`,
    repo,
    baseBranch: "main",
    verifySteps: ["The test file exists.", "The test passes."],
  };
}

function readAllText(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(fs.readFileSync(p, "utf-8"));
    }
  };
  walk(dir);
  return out.join("\n");
}

describe("QenDriver with the mock transport", () => {
  let repo: string;
  let driver: QenDriver;
  let mock: MockTransport;

  beforeEach(() => {
    repo = tmpGitRepo();
    mock = new MockTransport([
      { finalResponse: "mock: first done", usage: USAGE },
      { finalResponse: "mock: second done", usage: USAGE },
    ]);
    driver = new QenDriver(mock, { repoDir: repo, verifier: "tester" });
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("runs one ACI: state awaiting-verification, audit files written, usage recorded", async () => {
    const aci = makeAci(repo);
    const outcome = await driver.runAci(aci);
    expect(outcome.status).toBe("awaiting-verification");
    expect(outcome.attempt).toBe(1);
    expect(outcome.usage?.inputTokens).toBe(100);
    expect(mock.prompts).toHaveLength(1);
    expect(mock.prompts[0]).toContain("Do the test thing");

    const state = loadState(repo);
    expect(state.acis["aci-001"].status).toBe("awaiting-verification");
    expect(state.acis["aci-001"].attempts).toHaveLength(1);

    const aciFile = fs.readFileSync(path.join(repo, "aci-history", "aci-001.md"), "utf-8");
    expect(aciFile).toContain("Do the test thing");
    expect(aciFile).toContain("The test file exists.");
    const responseFile = fs.readFileSync(path.join(repo, "aci-history", "aci-001-response.md"), "utf-8");
    expect(responseFile).toContain("mock: first done");
    expect(responseFile).toContain("100 in (20 cached)");
  });

  it("refuses the next ACI while the first awaits verification (the gate)", async () => {
    await driver.runAci(makeAci(repo, "aci-001"));
    await expect(driver.runAci(makeAci(repo, "aci-002"))).rejects.toThrow(
      /aci-001 is awaiting-verification/,
    );
    expect(mock.prompts).toHaveLength(1);
  });

  it("lets the next ACI run after the first is verified", async () => {
    await driver.runAci(makeAci(repo, "aci-001"));
    driver.verifyAci("aci-001", "pass", "Files exist, tests green.");
    const outcome = await driver.runAci(makeAci(repo, "aci-002"));
    expect(outcome.status).toBe("awaiting-verification");
    expect(mock.prompts).toHaveLength(2);
    const state = loadState(repo);
    expect(state.acis["aci-001"].status).toBe("verified");
    const verifyFile = fs.readFileSync(path.join(repo, "aci-history", "aci-001-verify.md"), "utf-8");
    expect(verifyFile).toContain("PASS");
    expect(verifyFile).toContain("Files exist, tests green.");
  });

  it("fail → fix → re-verify cycle", async () => {
    await driver.runAci(makeAci(repo, "aci-001"));
    driver.verifyAci("aci-001", "fail", "Wrong file.");
    const state = loadState(repo);
    expect(state.acis["aci-001"].status).toBe("failed");

    // A different ACI is refused while this one is failed (the gate).
    await expect(driver.runAci(makeAci(repo, "aci-002"))).rejects.toThrow(
      /aci-001 is failed/,
    );
    // The failed ACI itself may be re-run as a fix.
    const fix = await driver.runAci(makeAci(repo, "aci-001"), {
      fixNote: "Use the right file.",
    });
    expect(fix.attempt).toBe(2);
    expect(mock.prompts[1]).toContain("Use the right file.");
    expect(mock.prompts[1]).toContain("Fix note from verification");
    driver.verifyAci("aci-001", "pass", "Fixed.");
    expect(loadState(repo).acis["aci-001"].status).toBe("verified");
  });

  it("refuses to re-run an already verified ACI", async () => {
    await driver.runAci(makeAci(repo, "aci-001"));
    driver.verifyAci("aci-001", "pass");
    await expect(driver.runAci(makeAci(repo, "aci-001"))).rejects.toThrow(
      /already verified/,
    );
  });

  it("dryRun checks the gate without calling the transport", async () => {
    const aci = makeAci(repo);
    expect(driver.dryRun(aci)).toEqual({ ok: true });
    expect(mock.prompts).toHaveLength(0);
    await driver.runAci(aci);
    expect(() => driver.dryRun(makeAci(repo, "aci-002"))).toThrow(
      /awaiting-verification/,
    );
  });

  it("refuses a directory that is not a git repo", async () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "qen-plain-"));
    const plainDriver = new QenDriver(mock, { repoDir: plain, verifier: "tester" });
    await expect(plainDriver.runAci(makeAci(plain))).rejects.toThrow(/Not a git repo/);
    fs.rmSync(plain, { recursive: true, force: true });
  });

  it("never lets the key into state, audit files, or returned output", async () => {
    const echoMock = new MockTransport([
      { finalResponse: `done, and the key was ${FAKE_KEY} all along`, usage: USAGE },
    ]);
    const keyed = new QenDriver(echoMock, {
      repoDir: repo,
      verifier: "tester",
      secrets: [FAKE_KEY],
    });
    const outcome = await keyed.runAci(makeAci(repo));
    expect(outcome.finalResponse).not.toContain(FAKE_KEY);
    expect(outcome.finalResponse).toContain("[REDACTED]");
    const blob = readAllText(repo);
    expect(blob).not.toContain(FAKE_KEY);
  });
});

describe("config", () => {
  it("missing key fails clean with KEY_MISSING", () => {
    const config = loadConfig({ ...process.env, CODEX_API_KEY: undefined, OPENAI_API_KEY: undefined });
    expect(() => requireApiKey(config)).toThrow(/No Codex API key configured/);
  });

  it("prefers CODEX_API_KEY over OPENAI_API_KEY", () => {
    const config = loadConfig({
      ...process.env,
      CODEX_API_KEY: "codex-key",
      OPENAI_API_KEY: "openai-key",
    });
    expect(config.apiKey).toBe("codex-key");
  });

  it("refuses GPT-5 models", () => {
    expect(() => loadConfig({ ...process.env, QEN_CODEX_MODEL: "gpt-5" })).toThrow(
      /GPT-5 is deprecated/,
    );
    expect(() => loadConfig({ ...process.env, QEN_CODEX_MODEL: "gpt-5.1" })).toThrow(
      /GPT-5 is deprecated/,
    );
  });

  it("accepts a supported model", () => {
    const config = loadConfig({ ...process.env, QEN_CODEX_MODEL: "gpt-6.2-sol" });
    expect(config.model).toBe("gpt-6.2-sol");
  });
});

describe("CLI (built dist)", () => {
  const cliPath = new URL("../dist/cli.js", import.meta.url).pathname;
  let repo: string;

  beforeEach(() => {
    repo = tmpGitRepo();
  });
  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
    const cleanEnv = { ...process.env, ...env };
    delete cleanEnv.CODEX_API_KEY;
    delete cleanEnv.OPENAI_API_KEY;
    return spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf-8",
      env: cleanEnv,
    });
  }

  function writeAciFile(id = "aci-001"): string {
    const file = path.join(repo, `${id}.json`);
    fs.writeFileSync(file, JSON.stringify(makeAci(repo, id)), "utf-8");
    return file;
  }

  it("--help exits 0", () => {
    const r = runCli(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("qen-codex");
  });

  it("run without a key and without --mock exits 2 with KEY_MISSING", () => {
    const r = runCli(["run", "--aci", writeAciFile(), "--repo", repo]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("No Codex API key configured");
    expect(r.stderr).not.toContain("sk-");
  });

  it("run --mock end to end, then verify, then status", () => {
    const aciFile = writeAciFile();
    const run = runCli(["run", "--aci", aciFile, "--repo", repo, "--mock"]);
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("awaiting-verification");
    const verify = runCli(["verify", "--aci", "aci-001", "--pass", "--note", "ok", "--repo", repo]);
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain("verified");
    const status = runCli(["status", "--repo", repo]);
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("aci-001 — verified");
  });

  it("run --dry-run works with no key and makes no state", () => {
    const r = runCli(["run", "--aci", writeAciFile(), "--repo", repo, "--dry-run"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("dry run ok");
    expect(r.stdout).toContain("key: missing");
    expect(fs.existsSync(path.join(repo, ".qen-driver", "state.json"))).toBe(false);
  });
});
