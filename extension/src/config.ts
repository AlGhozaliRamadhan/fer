/**
 * `.fer/config.json` — project identity written by `fer init` into the
 * *target* project (the user's game repo FER operates on; not this
 * tool's own repo). Shape is intentionally minimal in v1:
 * docs/protocol-spec.md's "Project identity" section and ADR-0009 lock
 * in `projectName`/`protocolVersion` only. Push-side change detection
 * lives in separate files (`.fer/script-baseline.json`,
 * `.fer/pull-manifest.json`) so this config stays handshake-only —
 * don't grow it without an ADR.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as vscode from "vscode";
import { PROTOCOL_VERSION } from "./protocol/messages";

export interface FerConfig {
  projectName: string;
  protocolVersion: number;
}

export const FER_DIR_NAME = ".fer";
export const CONFIG_FILE_NAME = "config.json";

/** Absolute path to `<projectRoot>/.fer/config.json`. */
export function configPath(projectRoot: string): string {
  return path.join(projectRoot, FER_DIR_NAME, CONFIG_FILE_NAME);
}

/**
 * Picks the project root: the first VS Code workspace folder. FER v1
 * doesn't support multi-root workspaces — no ADR authorizes it, and
 * ADR-0005 keeps v1's scope narrow. If more than one folder is open we
 * use the first and rely on the user keeping a single-root workspace.
 */
export function getWorkspaceRoot(): string | undefined {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    return undefined;
  }
  return folders[0].uri.fsPath;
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
      return { projectName: obj.projectName as string, protocolVersion: obj.protocolVersion as number };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function writeConfig(projectRoot: string, config: FerConfig): Promise<void> {
  const dir = path.join(projectRoot, FER_DIR_NAME);
  await fs.mkdir(dir, { recursive: true });
  const body =
    JSON.stringify({ projectName: config.projectName, protocolVersion: config.protocolVersion }, null, 2) + "\n";
  await fs.writeFile(configPath(projectRoot), body, "utf8");
}

export function defaultConfig(projectName: string): FerConfig {
  return { projectName, protocolVersion: PROTOCOL_VERSION };
}
