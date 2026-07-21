/**
 * `fer status` — summarizes project identity, bridge state, last pull,
 * and how many local scripts differ from the push baseline (ADR-0005).
 * Does not query Studio's live state (that would be a pull).
 *
 * Phase 5: full report goes to the FER Output channel; the notification
 * is a short summary so it stays readable.
 */
import * as vscode from "vscode";
import { getWorkspaceRoot, readConfig } from "../config";
import { readManifest } from "../writer/manifest";
import { readBaseline } from "../writer/baseline";
import { collectPushItems } from "../server/PushCollector";
import type { BridgeServer } from "../server/BridgeServer";

export type LogFn = (line: string) => void;

export async function runStatus(server: BridgeServer, log?: LogFn): Promise<void> {
  const root = getWorkspaceRoot();
  if (!root) {
    vscode.window.showInformationMessage("FER: no workspace open.");
    return;
  }

  const lines: string[] = [];

  const config = await readConfig(root);
  lines.push(
    config
      ? `Project: ${config.projectName} (protocol v${config.protocolVersion})`
      : "Not a FER project — run 'FER: Init' or connect from Studio to set one up.",
  );

  lines.push(
    server.port
      ? `Bridge server: listening on 127.0.0.1:${server.port}`
      : "Bridge server: not running",
  );
  if (server.hasPending) {
    lines.push(
      `Studio plugin: connected (project setup pending — claimed "${server.pendingProjectName ?? "?"}")`,
    );
  } else {
    lines.push(server.session ? "Studio plugin: connected" : "Studio plugin: not connected");
  }

  const manifest = await readManifest(root);
  lines.push(
    manifest ? `Last pull: ${manifest.lastPullAt} — ${manifest.itemCount} items` : "Last pull: never",
  );

  const baseline = await readBaseline(root);
  if (baseline?.lastSyncAt) {
    lines.push(
      `Script baseline: ${baseline.lastSyncAt} — ${Object.keys(baseline.scripts).length} script(s)`,
    );
  } else {
    lines.push("Script baseline: none (pull first)");
  }

  let changeCount: number | undefined;
  if (manifest) {
    try {
      const { items } = await collectPushItems(root, () => {
        /* quiet for status */
      });
      changeCount = items.length;
      lines.push(
        items.length === 0 ? "Local script changes: none" : `Local script changes: ${items.length}`,
      );
      if (items.length > 0 && items.length <= 20) {
        for (const item of items) {
          lines.push(`  · ${item.path}`);
        }
      } else if (items.length > 20) {
        for (const item of items.slice(0, 20)) {
          lines.push(`  · ${item.path}`);
        }
        lines.push(`  … and ${items.length - 20} more`);
      }
    } catch {
      lines.push("Local script changes: (unavailable)");
    }
  }

  if (log) {
    log("—— status ——");
    for (const line of lines) {
      log(line);
    }
    log("——————");
  }

  // Short toast; full detail is in the Output channel when log is provided.
  const short: string[] = [];
  if (config) {
    short.push(config.projectName);
  }
  short.push(server.port ? `:${server.port}` : "offline");
  if (server.hasPending) {
    short.push(`setup pending (${server.pendingProjectName ?? "?"})`);
  } else {
    short.push(server.session ? "plugin connected" : "plugin disconnected");
  }
  if (changeCount !== undefined) {
    short.push(changeCount === 0 ? "no script changes" : `${changeCount} script change(s)`);
  }

  const choice = await vscode.window.showInformationMessage(
    `FER: ${short.join(" · ")}`,
    "Show Output",
  );
  if (choice === "Show Output") {
    await vscode.commands.executeCommand("fer.showOutput");
  }
}
