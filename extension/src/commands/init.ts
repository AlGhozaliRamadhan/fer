/**
 * `fer init` — writes `.fer/config.json` in the current workspace
 * (docs/protocol-spec.md "Project identity", ADR-0009).
 */
import * as vscode from "vscode";
import { getWorkspaceRoot, readConfig, writeConfig, defaultConfig } from "../config";

export type LogFn = (line: string) => void;

export async function runInit(log: LogFn): Promise<void> {
  const root = getWorkspaceRoot();
  if (!root) {
    vscode.window.showErrorMessage("FER: open a folder first — Init needs a workspace folder.");
    return;
  }

  const existing = await readConfig(root);
  if (existing) {
    const choice = await vscode.window.showWarningMessage(
      `This folder is already a FER project ("${existing.projectName}"). Re-initialize?`,
      { modal: true },
      "Re-initialize",
    );
    if (choice !== "Re-initialize") {
      return;
    }
  }

  const suggested = existing?.projectName ?? vscode.workspace.name ?? "my-game";
  const projectName = await vscode.window.showInputBox({
    title: "FER: project name",
    prompt:
      "Name for this folder. Use the same name in the Studio FER panel (or connect first and bind from VS Code).",
    placeHolder: "my-game",
    value: suggested,
    ignoreFocusOut: true,
    validateInput: (value) => (value.trim().length === 0 ? "Project name can't be empty" : undefined),
  });
  if (!projectName) {
    return; // cancelled
  }

  const trimmed = projectName.trim();
  await writeConfig(root, defaultConfig(trimmed));
  log(`initialized .fer/config.json — projectName=${trimmed}`);
  vscode.window.showInformationMessage(
    `FER: initialized "${trimmed}". Connect the Studio plugin with that name (or it will prompt you to bind), then run FER: Pull.`,
  );
}
