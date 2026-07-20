/**
 * VS Code extension entrypoint — Phase 3–5 (ADR-0013).
 *
 * Owns the extension lifecycle: starts the loopback bridge server
 * (ADR-0001/0002/0009), wires the four v1 commands (ADR-0005), status bar
 * (Phase 5), and tears everything down on deactivate.
 */
import * as vscode from "vscode";
import { getWorkspaceRoot, readConfig } from "./config";
import { runInit } from "./commands/init";
import { runPull } from "./commands/pull";
import { runPush } from "./commands/push";
import { runStatus } from "./commands/status";
import { BridgeServer } from "./server/BridgeServer";
import { PullOrchestrator } from "./server/PullOrchestrator";
import { PushOrchestrator } from "./server/PushOrchestrator";
import { Writer } from "./writer/Writer";
import { createStatusBar, type StatusBarHandle } from "./ui/statusBar";
import { FerTreeDataProvider } from "./ui/activityBar";

let server: BridgeServer | undefined;
let statusBar: StatusBarHandle | undefined;
let treeDataProvider: FerTreeDataProvider | undefined;
/** Mirrors `.fer/config.json`'s projectName for the sync handshake path. */
let cachedProjectName: string | undefined;
/** One sync op at a time — pull and push both race on the same project root. */
let syncInFlight = false;

async function refreshProjectName(): Promise<void> {
  const root = getWorkspaceRoot();
  if (!root) {
    cachedProjectName = undefined;
    return;
  }
  const config = await readConfig(root);
  cachedProjectName = config?.projectName;
}

function createLog(channel: vscode.OutputChannel): (line: string) => void {
  return (line: string) => {
    channel.appendLine(`[${new Date().toISOString()}] ${line}`);
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const channel = vscode.window.createOutputChannel("FER");
  const log = createLog(channel);

  await refreshProjectName();

  server = new BridgeServer(() => cachedProjectName, log);

  try {
    const port = await server.start();
    log(`bridge server listening on 127.0.0.1:${port}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log(`failed to start bridge server: ${message}`);
    vscode.window.showErrorMessage(
      `FER: could not start bridge server — ${message}. Free ports 34873–34877 or close another FER instance.`,
    );
  }

  statusBar = createStatusBar(server);

  treeDataProvider = new FerTreeDataProvider(server, () => cachedProjectName);
  const treeView = vscode.window.createTreeView("ferSidebar", { treeDataProvider });

  context.subscriptions.push(
    channel,
    { dispose: () => server?.stop() },
    { dispose: () => statusBar?.dispose() },
    { dispose: () => treeView.dispose() },
    { dispose: () => treeDataProvider?.dispose() },
    vscode.commands.registerCommand("fer.showOutput", () => {
      channel.show(true);
    }),
    vscode.commands.registerCommand("fer.init", async () => {
      await runInit(log);
      await refreshProjectName();
      statusBar?.refresh();
      treeDataProvider?.refresh();
      log(`projectName now ${cachedProjectName ?? "(none)"}`);
    }),
    vscode.commands.registerCommand("fer.pull", async () => {
      if (!server) {
        vscode.window.showErrorMessage("FER: bridge server is not running.");
        return;
      }
      if (syncInFlight) {
        vscode.window.showWarningMessage("FER: a pull or push is already in progress.");
        return;
      }
      const root = getWorkspaceRoot();
      if (!root) {
        vscode.window.showErrorMessage("FER: open a folder first.");
        return;
      }
      const config = await readConfig(root);
      if (!config) {
        vscode.window.showErrorMessage("FER: not a FER project — run 'FER: Init' first.");
        return;
      }
      // Writer is rooted at the current workspace each pull (ADR-0014), so a
      // folder change between commands doesn't write into a stale path.
      const writer = new Writer(root, log);
      const orchestrator = new PullOrchestrator(writer, log);
      syncInFlight = true;
      statusBar?.setBusy("pull");
      treeDataProvider?.refresh(true);
      try {
        await runPull(server, orchestrator, log);
      } finally {
        syncInFlight = false;
        statusBar?.setBusy(undefined);
        treeDataProvider?.refresh(false);
      }
    }),
    vscode.commands.registerCommand("fer.push", async () => {
      if (!server) {
        vscode.window.showErrorMessage("FER: bridge server is not running.");
        return;
      }
      if (syncInFlight) {
        vscode.window.showWarningMessage("FER: a pull or push is already in progress.");
        return;
      }
      const root = getWorkspaceRoot();
      if (!root) {
        vscode.window.showErrorMessage("FER: open a folder first.");
        return;
      }
      const config = await readConfig(root);
      if (!config) {
        vscode.window.showErrorMessage("FER: not a FER project — run 'FER: Init' first.");
        return;
      }
      const orchestrator = new PushOrchestrator(log);
      syncInFlight = true;
      statusBar?.setBusy("push");
      treeDataProvider?.refresh(true);
      try {
        await runPush(server, orchestrator, log);
      } finally {
        syncInFlight = false;
        statusBar?.setBusy(undefined);
        treeDataProvider?.refresh(false);
      }
    }),
    vscode.commands.registerCommand("fer.status", async () => {
      if (!server) {
        vscode.window.showErrorMessage("FER: bridge server is not running.");
        return;
      }
      await runStatus(server, log);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await refreshProjectName();
      statusBar?.refresh();
      treeDataProvider?.refresh();
      log(`workspace folders changed — projectName=${cachedProjectName ?? "(none)"}`);
    }),
  );

  log(`activated — projectName=${cachedProjectName ?? "(none; run FER: Init)"}`);
}

export function deactivate(): void {
  statusBar?.dispose();
  statusBar = undefined;
  treeDataProvider?.dispose();
  treeDataProvider = undefined;
  server?.stop();
  server = undefined;
}
