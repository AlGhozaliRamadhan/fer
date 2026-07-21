/**
 * Pure `.fer/config.json` I/O — split from `config.ts` so the
 * filesystem-only side has no `vscode` import, which lets offline
 * tests load it without a VS Code host.
 *
 * `config.ts` also exposes `getWorkspaceRoot()`, which does need
 * `vscode.workspace.workspaceFolders`; that function stays in
 * `config.ts` so its `vscode` dependency is isolated.
 *
 * ADR-0016 adds optional `placeId` so a published Roblox place is the
 * stable project key; `projectName` remains the human label.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PROTOCOL_VERSION } from "./protocol/messages";

export interface FerConfig {
  projectName: string;
  protocolVersion: number;
  /** Roblox place id when known (published place). */
  placeId?: number;
}

export const FER_DIR_NAME = ".fer";
export const CONFIG_FILE_NAME = "config.json";

/** Absolute path to `<projectRoot>/.fer/config.json`. */
export function configPath(projectRoot: string): string {
  return path.join(projectRoot, FER_DIR_NAME, CONFIG_FILE_NAME);
}

export async function readConfig(projectRoot: string): Promise<FerConfig | undefined> {
  try {
    const raw = await fs.readFile(configPath(projectRoot), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as Record<string, unknown>).projectName === "string" &&
      typeof (parsed as Record<string, unknown>).protocolVersion === "number"
    ) {
      const obj = parsed as Record<string, unknown>;
      const config: FerConfig = {
        projectName: obj.projectName as string,
        protocolVersion: obj.protocolVersion as number,
      };
      if (typeof obj.placeId === "number" && Number.isFinite(obj.placeId) && obj.placeId > 0) {
        config.placeId = obj.placeId;
      }
      return config;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function writeConfig(projectRoot: string, config: FerConfig): Promise<void> {
  const dir = path.join(projectRoot, FER_DIR_NAME);
  await fs.mkdir(dir, { recursive: true });
  const bodyObj: Record<string, unknown> = {
    projectName: config.projectName,
    protocolVersion: config.protocolVersion,
  };
  if (config.placeId !== undefined && config.placeId > 0) {
    bodyObj.placeId = config.placeId;
  }
  const body = JSON.stringify(bodyObj, null, 2) + "\n";
  await fs.writeFile(configPath(projectRoot), body, "utf8");
}

export function defaultConfig(projectName: string, placeId?: number): FerConfig {
  const config: FerConfig = { projectName, protocolVersion: PROTOCOL_VERSION };
  if (placeId !== undefined && placeId > 0) {
    config.placeId = placeId;
  }
  return config;
}
