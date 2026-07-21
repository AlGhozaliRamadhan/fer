/**
 * `.fer/config.json` — project identity written by `fer init` into the
 * *target* project (the user's game repo FER operates on; not this
 * tool's own repo). Shape is intentionally minimal in v1:
 * docs/protocol-spec.md's "Project identity" section and ADR-0009 lock
 * in `projectName`/`protocolVersion` only. Push-side change detection
 * lives in separate files (`.fer/script-baseline.json`,
 * `.fer/pull-manifest.json`) so this config stays handshake-only —
 * don't grow it without an ADR.
 *
 * The pure-FS operations (`readConfig`/`writeConfig`/`defaultConfig`)
 * live in `./ferConfig` so they can be exercised by offline unit tests
 * without importing `vscode` (which `getWorkspaceRoot` here requires).
 */
import * as vscode from "vscode";

export * from "./ferConfig";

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
