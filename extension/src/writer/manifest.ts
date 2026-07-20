/**
 * `.fer/pull-manifest.json` — the set of files the last successful pull
 * wrote, used purely for stale-file pruning on the next pull (ADR-0014).
 * Deliberately separate from `.fer/config.json`: that file's growth is
 * earmarked for Phase 4/5 push-diffing state (ADR-0009 consequences),
 * a different concern from pull-side pruning.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { toJsonFile } from "./serialize";

const MANIFEST_FILE = "pull-manifest.json";

export interface PullManifest {
  /** Relative, posix-style paths of every file the last successful pull wrote. */
  paths: string[];
  lastPullAt: string;
  itemCount: number;
}

export function manifestPath(rootDir: string): string {
  return path.join(rootDir, ".fer", MANIFEST_FILE);
}

export async function readManifest(rootDir: string): Promise<PullManifest | undefined> {
  try {
    const raw = await fs.readFile(manifestPath(rootDir), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      Array.isArray((parsed as Record<string, unknown>).paths)
    ) {
      return parsed as PullManifest;
    }
    return undefined;
  } catch {
    // No manifest yet (first pull), or file missing/corrupt — treat as empty.
    return undefined;
  }
}

export async function writeManifest(rootDir: string, manifest: PullManifest): Promise<void> {
  const body = toJsonFile({
    paths: [...manifest.paths].sort(),
    lastPullAt: manifest.lastPullAt,
    itemCount: manifest.itemCount,
  });
  await fs.mkdir(path.dirname(manifestPath(rootDir)), { recursive: true });
  await fs.writeFile(manifestPath(rootDir), body, "utf8");
}
