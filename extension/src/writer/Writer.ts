/**
 * Filesystem writer — Phase 3 (ADR-0013). Materializes `PullItem`s onto
 * disk per docs/naming-convention.md. The plugin owns naming/escaping
 * (ADR-0012); this module only decides *shape* (script file vs. leaf
 * meta.json vs. container directory + optional init.meta.json) and
 * handles determinism (ADR-0006) and stale-file pruning (ADR-0014).
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { PullItem } from "../protocol/messages";
import { resolveItemPath, toRelativePosix } from "./paths";
import { sortKeysDeep, toJsonFile } from "./serialize";
import { readManifest, writeManifest } from "./manifest";
import { hashSource, writeBaseline } from "./baseline";
import { isScriptFilePath } from "./scriptPaths";

export type LogFn = (line: string) => void;

export interface FinishPullResult {
  filesWritten: number;
  staleFilesRemoved: number;
}

function isMetaLeafPath(itemPath: string): boolean {
  return itemPath.endsWith(".meta.json");
}

/**
 * Field order matches the example in docs/naming-convention.md
 * (className, properties, attributes, needsManualExport, originalName,
 * siblingOrder). Fields are omitted rather than written as empty/false,
 * matching that doc's prose ("originalName is always present") — plain
 * Folders with nothing notable get no sidecar at all (see
 * containerNeedsMeta below).
 */
function buildMeta(item: PullItem): Record<string, unknown> {
  const meta: Record<string, unknown> = { className: item.className };
  if (item.properties !== undefined) {
    meta.properties = sortKeysDeep(item.properties);
  }
  if (item.attributes !== undefined) {
    meta.attributes = sortKeysDeep(item.attributes);
  }
  if (item.needsManualExport) {
    meta.needsManualExport = true;
  }
  meta.originalName = item.originalName;
  if (item.siblingOrder !== undefined) {
    meta.siblingOrder = item.siblingOrder;
  }
  return meta;
}

/**
 * Whether a container (directory-shaped item) needs an `init.meta.json`
 * inside it. Plain `Folder`s with nothing notable are reconstructible
 * from the directory name alone (docs/naming-convention.md); anything
 * else materialized as a directory (a `Model`, or an "unrepresentable"
 * instance that still has walked children) must record `className` at
 * minimum, or push couldn't reconstruct the instance type.
 */
function containerNeedsMeta(item: PullItem): boolean {
  if (item.kind === "folder" && item.className === "Folder") {
    return item.properties !== undefined || item.attributes !== undefined || item.siblingOrder !== undefined;
  }
  return true;
}

export class Writer {
  private writtenPaths = new Set<string>();
  private createdDirs = new Set<string>();

  constructor(
    private readonly rootDir: string,
    private readonly log: LogFn,
  ) {}

  /** Call once at the start of a pull, before any writeBatch calls. */
  async beginPull(): Promise<void> {
    this.writtenPaths.clear();
    this.createdDirs.clear();
    await fs.mkdir(this.rootDir, { recursive: true });
  }

  async writeBatch(items: PullItem[]): Promise<void> {
    for (const item of items) {
      await this.writeItem(item);
    }
  }

  /** Call once after the final batch (on `pull_complete`) to prune stale files and persist the manifest. */
  async finishPull(itemCount: number): Promise<FinishPullResult> {
    const previous = await readManifest(this.rootDir);
    let staleFilesRemoved = 0;

    if (previous) {
      const stale = previous.paths.filter((p) => !this.writtenPaths.has(p));
      const touchedDirs = new Set<string>();

      for (const rel of stale) {
        const abs = path.join(this.rootDir, ...rel.split("/"));
        try {
          await fs.rm(abs, { force: true });
          staleFilesRemoved += 1;
          this.log(`pruned stale file: ${rel}`);
        } catch (err) {
          this.log(`could not remove stale file ${rel}: ${String(err)}`);
          continue;
        }
        let dir = path.dirname(abs);
        while (dir.length > this.rootDir.length && dir.startsWith(this.rootDir)) {
          touchedDirs.add(dir);
          dir = path.dirname(dir);
        }
      }

      // Deepest first, so a parent can become empty in turn once its child is removed.
      const orderedDirs = [...touchedDirs].sort((a, b) => b.length - a.length);
      for (const dir of orderedDirs) {
        try {
          const entries = await fs.readdir(dir);
          if (entries.length === 0) {
            await fs.rmdir(dir);
          }
        } catch {
          // Already gone, not empty, or a race with another writer — any of these is fine to ignore.
        }
      }
    }

    const now = new Date().toISOString();
    await writeManifest(this.rootDir, {
      paths: [...this.writtenPaths],
      lastPullAt: now,
      itemCount,
    });

    // Rebuild script baseline from what we just wrote so the next push
    // only sends real post-pull edits (Phase 4).
    await this.writeScriptBaseline(now);

    return { filesWritten: this.writtenPaths.size, staleFilesRemoved };
  }

  private async writeScriptBaseline(lastSyncAt: string): Promise<void> {
    const scripts: Record<string, string> = {};
    for (const rel of this.writtenPaths) {
      if (!isScriptFilePath(rel)) {
        continue;
      }
      const abs = path.join(this.rootDir, ...rel.split("/"));
      try {
        const source = await fs.readFile(abs, "utf8");
        scripts[rel] = hashSource(source);
      } catch (err) {
        this.log(`baseline skip (unreadable after pull): ${rel} — ${String(err)}`);
      }
    }
    await writeBaseline(this.rootDir, { lastSyncAt, scripts });
    this.log(`script baseline written — ${Object.keys(scripts).length} script(s)`);
  }

  private async ensureDir(absDir: string): Promise<void> {
    if (this.createdDirs.has(absDir)) {
      return;
    }
    await fs.mkdir(absDir, { recursive: true });
    this.createdDirs.add(absDir);
  }

  private trackFile(absPath: string): void {
    this.writtenPaths.add(toRelativePosix(this.rootDir, absPath));
  }

  private async writeJsonFile(absPath: string, content: unknown): Promise<void> {
    await this.ensureDir(path.dirname(absPath));
    await fs.writeFile(absPath, toJsonFile(content), "utf8");
    this.trackFile(absPath);
  }

  private async writeItem(item: PullItem): Promise<void> {
    const absPath = resolveItemPath(this.rootDir, item.path);

    if (item.kind === "script" || isScriptFilePath(item.path)) {
      await this.ensureDir(path.dirname(absPath));
      await fs.writeFile(absPath, item.source ?? "", "utf8");
      this.trackFile(absPath);
      // NOTE: scripts can carry `properties`/`attributes` (RunContext,
      // Enabled, custom attributes — see plugin/src/core/Serializer.lua)
      // but docs/naming-convention.md defines no sidecar shape for
      // scripts. Per CLAUDE.md's "docs win over code", we don't invent
      // one here — that data is dropped in v1 (ADR-0014). Revisit if
      // naming-convention.md gains a script-sidecar row.
      return;
    }

    if (isMetaLeafPath(item.path)) {
      await this.writeJsonFile(absPath, buildMeta(item));
      return;
    }

    // Container: directory-shaped path (no recognized file extension).
    await this.ensureDir(absPath);
    if (containerNeedsMeta(item)) {
      await this.writeJsonFile(path.join(absPath, "init.meta.json"), buildMeta(item));
    }
  }
}
