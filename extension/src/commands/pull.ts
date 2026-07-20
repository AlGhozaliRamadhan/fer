/**
 * `fer pull` — extracts the connected game into files (ADR-0005).
 * Requires a Studio plugin session already established on the bridge
 * server (the plugin initiates the connection; the extension can only
 * wait for it — ADR-0009).
 */
import * as vscode from "vscode";
import type { BridgeServer } from "../server/BridgeServer";
import type { PullOrchestrator } from "../server/PullOrchestrator";
import { formatUserError } from "../ui/errors";

export type LogFn = (line: string) => void;

export async function runPull(
  server: BridgeServer,
  orchestrator: PullOrchestrator,
  log: LogFn,
): Promise<void> {
  const session = server.session;
  if (!session) {
    const portInfo = server.port ? `port ${server.port}` : "no port bound";
    vscode.window.showErrorMessage(
      `FER: no Studio plugin connected (bridge on ${portInfo}). In Studio, open the FER panel, set the same project name as .fer/config.json, and Connect.`,
    );
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "FER: pulling from Studio",
      cancellable: false,
    },
    async (progress) => {
      try {
        progress.report({ message: "waiting for plugin…" });
        const result = await orchestrator.pull(session, "game");
        progress.report({ message: `done — ${result.itemCount} items` });
        const prune =
          result.staleFilesRemoved > 0 ? `, removed ${result.staleFilesRemoved} stale file(s)` : "";
        vscode.window.showInformationMessage(
          `FER: pull complete — ${result.itemCount} items written${prune}.`,
        );
        log(
          `pull complete — items=${result.itemCount} batches=${result.batchCount} filesWritten=${result.filesWritten} staleFilesRemoved=${result.staleFilesRemoved}`,
        );
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const message = formatUserError(raw);
        log(`pull failed: ${raw}`);
        vscode.window.showErrorMessage(`FER: pull failed — ${message}`);
      }
    },
  );
}
