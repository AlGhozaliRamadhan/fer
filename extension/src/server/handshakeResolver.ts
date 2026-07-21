/**
 * Glue between VS Code state (workspace, .fer/config.json, project
 * registry) and the bridge server's handshake contract —
 * ADR-0015 + ADR-0016.
 *
 * Preference order (ADR-0016):
 *   1. open config placeId matches hello.placeId → fast-path
 *   2. open config projectName matches → fast-path (attach placeId if new)
 *   3. registry placeId + open folder is that path → register-auto
 *   4. registry name + open folder is that path → register-auto
 *   5. open config name conflicts with claimed name → conflict
 *      (unless placeIds match — place wins and we treat as rename)
 *   6. otherwise → pending
 */
import { readConfig, writeConfig, defaultConfig, type FerConfig } from "../ferConfig";
import type { ProjectRegistry } from "./ProjectRegistry";
import type { HandshakeClaim, HandshakeResolver } from "./BridgeServer";

export type LogFn = (line: string) => void;

export interface ResolverDeps {
  registry: ProjectRegistry;
  log: LogFn;
  getWorkspaceRoot: () => string | undefined;
}

export function createHandshakeResolver(deps: ResolverDeps): HandshakeResolver {
  return async (claim: HandshakeClaim) => {
    const claimedName = claim.projectName;
    const placeId = normalizePlaceId(claim.placeId);
    const root = deps.getWorkspaceRoot();
    const config = root ? await readConfig(root) : undefined;

    // (1) PlaceId match on open workspace config — place is the root of truth.
    if (root && config && placeId && config.placeId === placeId) {
      await ensureRegistry(deps, {
        projectName: config.projectName || claimedName,
        workspacePath: root,
        placeId,
      });
      // Prefer the name already on disk; if empty, use claimed.
      const name = config.projectName || claimedName;
      if (config.projectName !== claimedName && claimedName) {
        // Soft rename: keep disk name for session accept so pull/push root
        // stays stable; registry still lists disk name.
        deps.log(
          `placeId ${placeId} matched config; plugin name "${claimedName}" vs config "${config.projectName}" — accepting config name`,
        );
      }
      return { kind: "fast-path", name, workspacePath: root };
    }

    // (2) Name match on open workspace config.
    if (root && config && config.projectName === claimedName) {
      if (placeId && config.placeId !== placeId) {
        // Stamp placeId onto config if missing or upgrade from unset.
        if (!config.placeId) {
          const next: FerConfig = { ...config, placeId };
          try {
            await writeConfig(root, next);
            deps.log(`stamped placeId ${placeId} onto .fer/config.json for "${claimedName}"`);
          } catch (err) {
            deps.log(`failed to stamp placeId: ${String(err)}`);
          }
        }
      }
      await ensureRegistry(deps, {
        projectName: claimedName,
        workspacePath: root,
        placeId: placeId ?? config.placeId,
      });
      return { kind: "fast-path", name: claimedName, workspacePath: root };
    }

    // (5) Name conflict — only if placeIds don't both match (handled above).
    // If config has a placeId and hello has a *different* placeId, treat as
    // conflict too (this folder is bound to another place).
    if (root && config && config.projectName !== claimedName) {
      if (placeId && config.placeId && config.placeId !== placeId) {
        deps.log(
          `handshake rejected: workspace placeId ${config.placeId} ≠ plugin placeId ${placeId}`,
        );
        return { kind: "conflict", name: config.projectName };
      }
      // Config name differs and no placeId agreement → classic conflict.
      if (!placeId || !config.placeId) {
        deps.log(
          `handshake rejected: workspace config is "${config.projectName}", plugin claimed "${claimedName}"`,
        );
        return { kind: "conflict", name: config.projectName };
      }
    }

    // (3) Registry by placeId + open folder is that path.
    if (root && placeId) {
      const byPlace = deps.registry.lookupByPlaceId(placeId);
      if (byPlace && pathsEqual(byPlace.workspacePath, root)) {
        if (!config) {
          try {
            await writeConfig(root, defaultConfig(claimedName || byPlace.projectName, placeId));
            deps.log(
              `auto-bound placeId ${placeId} ("${claimedName}") to open workspace "${root}"`,
            );
            await ensureRegistry(deps, {
              projectName: claimedName || byPlace.projectName,
              workspacePath: root,
              placeId,
            });
            return {
              kind: "register-auto",
              name: claimedName || byPlace.projectName,
              workspacePath: root,
            };
          } catch (err) {
            deps.log(`auto-bind by placeId writeConfig failed: ${String(err)}`);
          }
        }
      }
    }

    // (4) Registry by name + open folder is that path (ADR-0015).
    if (root && !config) {
      const reg = deps.registry.lookup(claimedName);
      if (reg && pathsEqual(reg.workspacePath, root)) {
        try {
          await writeConfig(root, defaultConfig(claimedName, placeId ?? reg.placeId));
          deps.log(`auto-bound registered project "${claimedName}" to open workspace "${root}"`);
          await ensureRegistry(deps, {
            projectName: claimedName,
            workspacePath: root,
            placeId: placeId ?? reg.placeId,
          });
          return { kind: "register-auto", name: claimedName, workspacePath: root };
        } catch (err) {
          deps.log(`auto-bind writeConfig failed: ${String(err)}`);
        }
      }
    }

    // (6) Pending — UI picks create/open folder (GitHub-style).
    const knownNames = uniqueNames(deps.registry.list().map((e) => e.projectName));
    return {
      kind: "pending",
      knownNames,
      placeId,
      placeName: claim.placeName,
      intent: claim.intent,
    };
  };
}

async function ensureRegistry(
  deps: ResolverDeps,
  entry: { projectName: string; workspacePath: string; placeId?: number },
): Promise<void> {
  deps.registry.register(entry);
}

function normalizePlaceId(placeId: number | undefined): number | undefined {
  if (typeof placeId === "number" && Number.isFinite(placeId) && placeId > 0) {
    return placeId;
  }
  return undefined;
}

function pathsEqual(a: string, b: string): boolean {
  return a === b || normalize(a) === normalize(b);
}

function normalize(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}
