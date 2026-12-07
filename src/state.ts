/**
 * State store: `.qen-driver/state.json` in the target repo.
 *
 * The state is the gate's memory. It survives context resets — the loop can
 * pick up where it left off because the file says what is verified and what
 * is still waiting. The state never holds a secret.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { emptyState, type DriverState } from "./types.js";

export const STATE_DIR = ".qen-driver";
export const STATE_FILE = "state.json";

export function statePath(repoDir: string): string {
  return path.join(repoDir, STATE_DIR, STATE_FILE);
}

export function loadState(repoDir: string): DriverState {
  const file = statePath(repoDir);
  if (!fs.existsSync(file)) return emptyState();
  const raw = JSON.parse(fs.readFileSync(file, "utf-8")) as DriverState;
  if (raw.version !== 1 || typeof raw.acis !== "object" || !Array.isArray(raw.order)) {
    throw new Error(
      `State file ${file} is not a v1 driver state. Delete it only if you mean to restart the loop from scratch.`,
    );
  }
  return raw;
}

/** Atomic-ish save: write temp, rename over. */
export function saveState(repoDir: string, state: DriverState): void {
  const dir = path.join(repoDir, STATE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${STATE_FILE}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, statePath(repoDir));
}
