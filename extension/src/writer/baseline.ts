/**
 * `.fer/script-baseline.json` — content hashes of every script the last
 * successful pull (or push) left on disk. Used by `fer push` to decide
 * which scripts changed (Phase 4). Kept separate from
 * `.fer/pull-manifest.json` (ADR-0014 pruning) and `.fer/config.json`
 * (project identity; ADR-0009) so each file has one job.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { toJsonFile } from "./serialize";

const BASELINE_FILE = "script-baseline.json";

export interface ScriptBaseline {
  /** ISO timestamp of the last pull/push that rewrote this baseline. */
  lastSyncAt: string;
  /** Relative posix path → sha256 hex of file contents (utf8). */
  scripts: Record<string, string>;
}

export function baselinePath(rootDir: string): string {
  return path.join(rootDir, ".fer", BASELINE_FILE);
}

/** Stable content hash for script Source / file bytes. */
export function hashSource(source: string): string {
  return crypto.createHash("sha256").update(source, "utf8").digest("hex");
}

export async function readBaseline(rootDir: string): Promise<ScriptBaseline | undefined> {
  try {
    const raw = await fs.readFile(baselinePath(rootDir), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as Record<string, unknown>).scripts === "object" &&
      (parsed as Record<string, unknown>).scripts !== null &&
      !Array.isArray((parsed as Record<string, unknown>).scripts)
    ) {
      const obj = parsed as Record<string, unknown>;
      const scripts: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj.scripts as Record<string, unknown>)) {
        if (typeof v === "string") {
          scripts[k] = v;
        }
      }
      return {
        lastSyncAt: typeof obj.lastSyncAt === "string" ? obj.lastSyncAt : "",
        scripts,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function writeBaseline(rootDir: string, baseline: ScriptBaseline): Promise<void> {
  // Sort keys so a no-op rewrite is a zero-line diff (ADR-0006 spirit).
  const sortedKeys = Object.keys(baseline.scripts).sort();
  const scripts: Record<string, string> = {};
  for (const k of sortedKeys) {
    scripts[k] = baseline.scripts[k];
  }
  const body = toJsonFile({
    lastSyncAt: baseline.lastSyncAt,
    scripts,
  });
  await fs.mkdir(path.dirname(baselinePath(rootDir)), { recursive: true });
  await fs.writeFile(baselinePath(rootDir), body, "utf8");
}
