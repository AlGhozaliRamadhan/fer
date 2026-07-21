/**
 * Global project registry — ADR-0015 / ADR-0016.
 *
 * Persists across workspace sessions in VS Code's `globalState`
 * (extension-host storage, NOT the project-level `.fer/config.json`).
 * Source of truth for "do we know about this project?" when a plugin
 * connects with a name/place that doesn't match the current workspace.
 *
 * Entries are (projectName → workspacePath), optionally with placeId
 * so a published Roblox place rebinds without retyping the name.
 */
import * as fs from "node:fs/promises";

export interface ProjectRegistryEntry {
  projectName: string;
  /** Absolute path to the workspace folder that owns this name. */
  workspacePath: string;
  /** Roblox place id when known (published place) — ADR-0016. */
  placeId?: number;
}

export interface ProjectRegistryState {
  /** Insertion order matters for the sidebar listing — this is an array, not a map. */
  entries: ProjectRegistryEntry[];
}

/**
 * Minimal persistence interface — matches the subset of
 * `vscode.Memento` we use, so the registry can be unit-tested without
 * a VS Code host.
 */
export interface RegistryStorage {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

const STORAGE_KEY = "fer.projectRegistry.v1";

export class ProjectRegistry {
  private entries: ProjectRegistryEntry[];

  constructor(private readonly storage: RegistryStorage) {
    this.entries = loadEntries(storage);
  }

  list(): ProjectRegistryEntry[] {
    return [...this.entries];
  }

  /** Most-recently-registered entry wins on name collision — keeps the list stable. */
  lookup(projectName: string): ProjectRegistryEntry | undefined {
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i].projectName === projectName) {
        return this.entries[i];
      }
    }
    return undefined;
  }

  /** Lookup by published place id (ADR-0016). Most recent wins. */
  lookupByPlaceId(placeId: number): ProjectRegistryEntry | undefined {
    if (!(placeId > 0)) {
      return undefined;
    }
    for (let i = this.entries.length - 1; i >= 0; i -= 1) {
      if (this.entries[i].placeId === placeId) {
        return this.entries[i];
      }
    }
    return undefined;
  }

  has(name: string): boolean {
    return this.lookup(name) !== undefined;
  }

  /**
   * Adds the entry, deduplicating by projectName (newest wins). If
   * placeId is set, also drops older entries with the same placeId so
   * one place maps to one folder.
   */
  register(entry: ProjectRegistryEntry): void {
    const normalized: ProjectRegistryEntry = {
      projectName: entry.projectName,
      workspacePath: entry.workspacePath,
    };
    if (entry.placeId !== undefined && entry.placeId > 0) {
      normalized.placeId = entry.placeId;
    }

    let filtered = this.entries.filter((e) => e.projectName !== normalized.projectName);
    if (normalized.placeId !== undefined) {
      filtered = filtered.filter((e) => e.placeId !== normalized.placeId);
    }
    filtered.push(normalized);
    this.entries = filtered;
    this.persist();
  }

  unregister(projectName: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.projectName !== projectName);
    if (this.entries.length === before) {
      return false;
    }
    this.persist();
    return true;
  }

  private persist(): void {
    void this.storage.update(STORAGE_KEY, { entries: this.entries });
  }
}

function loadEntries(storage: RegistryStorage): ProjectRegistryEntry[] {
  const raw = storage.get<ProjectRegistryState>(STORAGE_KEY);
  if (!raw || !Array.isArray(raw.entries)) {
    return [];
  }
  return raw.entries
    .filter(
      (e): e is ProjectRegistryEntry =>
        typeof e === "object" &&
        e !== null &&
        typeof e.projectName === "string" &&
        typeof e.workspacePath === "string",
    )
    .map((e) => {
      const out: ProjectRegistryEntry = {
        projectName: e.projectName,
        workspacePath: e.workspacePath,
      };
      if (typeof e.placeId === "number" && e.placeId > 0) {
        out.placeId = e.placeId;
      }
      return out;
    });
}

/**
 * Best-effort existence check for a registry entry's workspace folder.
 * Used by the sidebar to drop a "(missing)" marker on stale entries.
 */
export async function workspaceExists(workspacePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(workspacePath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}
