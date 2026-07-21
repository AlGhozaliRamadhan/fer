/**
 * `fer.addProject` / `fer.removeProject` — manage the global project
 * registry (ADR-0015 / ADR-0016). Behaves like a lightweight "known
 * repos" list: remember a folder ↔ name (and optional placeId) pair so
 * the next Studio connection can bind without re-typing.
 */
import * as vscode from "vscode";
import { readConfig, writeConfig, defaultConfig } from "../ferConfig";
import type { ProjectRegistry } from "../server/ProjectRegistry";

export type LogFn = (line: string) => void;

export interface AddProjectResult {
  projectName: string;
  workspacePath: string;
  wroteConfig: boolean;
  placeId?: number;
}

export interface BindOptions {
  placeId?: number;
}

/**
 * Register a folder under a project name. When `opts.preferredName` is
 * set (pending-handshake bind flow), the input box is pre-filled with
 * that name and config is written so the session can be accepted.
 */
export async function runAddProject(
  registry: ProjectRegistry,
  log: LogFn,
  opts?: {
    preferredName?: string;
    writeConfigIfMissing?: boolean;
    placeId?: number;
  },
): Promise<AddProjectResult | undefined> {
  const picked = await pickWorkspaceFolder();
  if (!picked) {
    return undefined; // cancelled
  }
  const folderName = basename(picked);
  const preferred = opts?.preferredName?.trim() || folderName;
  const writeIfMissing = opts?.writeConfigIfMissing !== false;
  const placeId = opts?.placeId && opts.placeId > 0 ? opts.placeId : undefined;

  const existingConfig = await readConfig(picked);
  const suggested = existingConfig?.projectName ?? preferred;

  const projectName = await vscode.window.showInputBox({
    title: "FER: add project",
    prompt: placeId
      ? `Project name for place ${placeId} at ${picked}`
      : `Project name for ${picked} (shown in Studio FER panel)`,
    placeHolder: folderName,
    value: suggested,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length === 0 ? "Project name can't be empty" : undefined),
  });
  if (!projectName) {
    return undefined; // cancelled
  }
  const trimmed = projectName.trim();

  let wroteConfig = false;
  if (existingConfig) {
    if (existingConfig.projectName !== trimmed) {
      const choice = await vscode.window.showWarningMessage(
        `Folder already has .fer/config.json for "${existingConfig.projectName}". Overwrite with "${trimmed}"?`,
        { modal: true },
        "Overwrite",
      );
      if (choice !== "Overwrite") {
        registry.register({
          projectName: existingConfig.projectName,
          workspacePath: picked,
          placeId: placeId ?? existingConfig.placeId,
        });
        log(
          `registered existing project "${existingConfig.projectName}" → ${picked} (kept on-disk name)`,
        );
        return {
          projectName: existingConfig.projectName,
          workspacePath: picked,
          wroteConfig: false,
          placeId: placeId ?? existingConfig.placeId,
        };
      }
      await writeConfig(picked, defaultConfig(trimmed, placeId ?? existingConfig.placeId));
      wroteConfig = true;
    } else if (placeId && existingConfig.placeId !== placeId) {
      await writeConfig(picked, {
        ...existingConfig,
        placeId,
      });
      wroteConfig = true;
    }
  } else if (writeIfMissing) {
    await writeConfig(picked, defaultConfig(trimmed, placeId));
    wroteConfig = true;
  }

  registry.register({ projectName: trimmed, workspacePath: picked, placeId });
  log(
    `registered project "${trimmed}" → ${picked}${placeId ? ` placeId=${placeId}` : ""}${
      wroteConfig ? " (wrote .fer/config.json)" : ""
    }`,
  );
  vscode.window.showInformationMessage(
    wroteConfig
      ? `FER: registered "${trimmed}" and wrote .fer/config.json.`
      : `FER: registered "${trimmed}" — connect from Studio to bind it.`,
  );
  return { projectName: trimmed, workspacePath: picked, wroteConfig, placeId };
}

/**
 * Bind a Studio-claimed name (+ optional placeId) to a concrete folder:
 * write config, register. Used by the pending-handshake UI.
 */
export async function bindProjectToFolder(
  registry: ProjectRegistry,
  projectName: string,
  workspacePath: string,
  log: LogFn,
  opts?: BindOptions,
): Promise<void> {
  const placeId = opts?.placeId && opts.placeId > 0 ? opts.placeId : undefined;
  const existing = await readConfig(workspacePath);
  if (existing && existing.projectName !== projectName) {
    // Allow if placeIds match — place is root of truth (ADR-0016).
    if (!(placeId && existing.placeId === placeId)) {
      throw new Error(
        `folder already initialized as "${existing.projectName}" — close it or re-init first`,
      );
    }
  }
  if (!existing) {
    await writeConfig(workspacePath, defaultConfig(projectName, placeId));
    log(`wrote .fer/config.json for "${projectName}" at ${workspacePath}`);
  } else if (placeId && existing.placeId !== placeId) {
    await writeConfig(workspacePath, { ...existing, placeId });
    log(`stamped placeId ${placeId} onto existing config at ${workspacePath}`);
  }
  registry.register({ projectName: existing?.projectName ?? projectName, workspacePath, placeId });
  log(
    `bound project "${existing?.projectName ?? projectName}" → ${workspacePath}${
      placeId ? ` placeId=${placeId}` : ""
    }`,
  );
}

/** Removes a project from the registry. Keeps `.fer/config.json` on disk intact. */
export async function runRemoveProject(
  registry: ProjectRegistry,
  projectName: string,
  log: LogFn,
): Promise<void> {
  const ok = registry.unregister(projectName);
  if (ok) {
    log(`unregistered project "${projectName}"`);
    vscode.window.showInformationMessage(`FER: unregistered "${projectName}".`);
  } else {
    vscode.window.showInformationMessage(`FER: "${projectName}" was not registered.`);
  }
}

export async function pickWorkspaceFolder(): Promise<string | undefined> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (root !== undefined) {
    const useOpen = await vscode.window.showQuickPick(
      [
        {
          label: `$(folder) ${root}`,
          description: "Use the currently open folder",
          value: root as string | undefined,
        },
        {
          label: "$(folder-opened) Pick another folder…",
          description: "",
          value: undefined as string | undefined,
        },
      ],
      { title: "FER: add project", placeHolder: "Choose the folder this project lives in" },
    );
    if (useOpen === undefined) {
      return undefined;
    }
    if (useOpen.value !== undefined) {
      return useOpen.value;
    }
  }
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Choose project folder",
    title: "FER: add project",
  });
  if (!picked || picked.length === 0) {
    return undefined;
  }
  return picked[0].fsPath;
}

function basename(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}
