/**
 * Builds the set of `PushItem`s for `fer push` (Phase 4).
 *
 * v1 push only ever sends changed *script* content (docs/protocol-spec.md).
 * A path is a candidate only if it was written by a prior pull
 * (`.fer/pull-manifest.json`) and looks like a script file. Change
 * detection is content-hash vs `.fer/script-baseline.json`.
 *
 * New scripts created only on disk (never pulled) are intentionally
 * ignored — applying them would require instance creation, which is out
 * of v1 scope. The user must create the instance in Studio and pull first.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PushItem } from "../protocol/messages";
import { readBaseline, writeBaseline, hashSource } from "../writer/baseline";
import { readManifest } from "../writer/manifest";
import { isScriptFilePath } from "../writer/scriptPaths";
import { resolveItemPath } from "../writer/paths";

export type LogFn = (line: string) => void;

export interface CollectPushResult {
  items: PushItem[];
  /** Paths that looked like scripts but could not be read (logged, skipped). */
  skippedUnreadable: number;
}

export async function collectPushItems(rootDir: string, log: LogFn): Promise<CollectPushResult> {
  const manifest = await readManifest(rootDir);
  if (!manifest) {
    throw new Error("no pull manifest — run 'FER: Pull' at least once before pushing");
  }

  const baseline = await readBaseline(rootDir);
  const baselineScripts = baseline?.scripts ?? {};

  const items: PushItem[] = [];
  let skippedUnreadable = 0;

  // Deterministic order so batch partitioning and logs are stable.
  const candidates = manifest.paths.filter(isScriptFilePath).sort();

  for (const rel of candidates) {
    let abs: string;
    try {
      abs = resolveItemPath(rootDir, rel);
    } catch {
      log(`push skip (path outside root): ${rel}`);
      skippedUnreadable += 1;
      continue;
    }

    let source: string;
    try {
      source = await fs.readFile(abs, "utf8");
    } catch (err) {
      log(`push skip (unreadable): ${rel} — ${String(err)}`);
      skippedUnreadable += 1;
      continue;
    }

    const hash = hashSource(source);
    const prev = baselineScripts[rel];
    if (prev !== undefined && prev === hash) {
      continue;
    }

    items.push({ path: rel, source });
  }

  log(
    `push collect — candidates=${candidates.length} changed=${items.length} skipped=${skippedUnreadable}`,
  );
  return { items, skippedUnreadable };
}

/**
 * After a successful push, fold applied paths' current hashes into the
 * baseline so a no-op re-push sends nothing. Paths that failed apply are
 * left at their previous baseline entry (still "changed" next time).
 */
export async function updateBaselineAfterPush(
  rootDir: string,
  appliedPaths: string[],
  log: LogFn,
): Promise<void> {
  if (appliedPaths.length === 0) {
    return;
  }

  const baseline = (await readBaseline(rootDir)) ?? { lastSyncAt: "", scripts: {} };
  const scripts = { ...baseline.scripts };

  for (const rel of appliedPaths) {
    const abs = path.join(rootDir, ...rel.split("/"));
    try {
      const source = await fs.readFile(abs, "utf8");
      scripts[rel] = hashSource(source);
    } catch (err) {
      log(`baseline update skipped for ${rel}: ${String(err)}`);
    }
  }

  await writeBaseline(rootDir, {
    lastSyncAt: new Date().toISOString(),
    scripts,
  });
  log(`baseline updated for ${appliedPaths.length} applied script(s)`);
}
