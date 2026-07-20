/**
 * `fer push` — sends changed local script sources to the connected Studio
 * session (ADR-0005, Phase 4). Requires an established bridge session
 * (plugin initiates; extension only waits — ADR-0009).
 *
 * v1 scope: script content only (docs/protocol-spec.md PushItem).
 */
import * as vscode from "vscode";
import type { BridgeServer } from "../server/BridgeServer";
import type { PushOrchestrator } from "../server/PushOrchestrator";
import { collectPushItems, updateBaselineAfterPush } from "../server/PushCollector";
import { getWorkspaceRoot } from "../config";
import { formatUserError } from "../ui/errors";

export type LogFn = (line: string) => void;

export async function runPush(
  server: BridgeServer,
  orchestrator: PushOrchestrator,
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

  const root = getWorkspaceRoot();
  if (!root) {
    vscode.window.showErrorMessage("FER: open a folder first.");
    return;
  }

  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: "FER: pushing to Studio",
      cancellable: false,
    },
    async (progress) => {
      try {
        progress.report({ message: "scanning local scripts…" });
        const { items } = await collectPushItems(root, log);

        if (items.length === 0) {
          vscode.window.showInformationMessage(
            "FER: push complete — nothing to push (no script changes since last pull/push).",
          );
          log("push complete — nothing to push");
          return;
        }

        progress.report({ message: `sending ${items.length} script(s)…` });
        const result = await orchestrator.push(session, items);

        await updateBaselineAfterPush(root, result.applied, log);

        const errPart =
          result.errors.length > 0 ? `, ${result.errors.length} error(s)` : "";
        vscode.window.showInformationMessage(
          `FER: push complete — applied ${result.applied.length}/${result.totalItems}${errPart}.`,
        );
        log(
          `push complete — total=${result.totalItems} batches=${result.batchCount} applied=${result.applied.length} errors=${result.errors.length}`,
        );
        for (const e of result.errors) {
          log(`  push error ${e.path}: ${e.code} — ${e.message}`);
        }
        if (result.errors.length > 0) {
          const choice = await vscode.window.showWarningMessage(
            `FER: ${result.errors.length} script(s) failed to apply — see FER Output for paths.`,
            "Show Output",
          );
          if (choice === "Show Output") {
            await vscode.commands.executeCommand("fer.showOutput");
          }
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        const message = formatUserError(raw);
        log(`push failed: ${raw}`);
        vscode.window.showErrorMessage(`FER: push failed — ${message}`);
      }
    },
  );
}
