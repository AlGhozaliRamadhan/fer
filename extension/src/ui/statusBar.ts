/**
 * Status bar item for the bridge (Phase 5 / ADR-0009 / ADR-0015): show
 * bound port, pending project setup, or whether the Studio plugin session
 * is connected. Click → FER: Status.
 */
import * as vscode from "vscode";
import type { BridgeServer } from "../server/BridgeServer";

export type StatusBarHandle = {
  refresh: () => void;
  setBusy: (label: "pull" | "push" | undefined) => void;
  dispose: () => void;
};

export function createStatusBar(server: BridgeServer): StatusBarHandle {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  item.command = "fer.status";
  item.name = "FER";

  let busy: "pull" | "push" | undefined;

  const refresh = (): void => {
    const port = server.port;
    const session = server.session;
    const pendingName = server.pendingProjectName;

    if (busy) {
      item.text = `$(sync~spin) FER ${busy}…`;
      item.tooltip = `FER: ${busy} in progress (port ${port ?? "—"})`;
      item.backgroundColor = undefined;
      item.show();
      return;
    }

    if (port === undefined) {
      item.text = "$(debug-disconnect) FER offline";
      item.tooltip = "FER bridge server is not running. Check the FER Output channel.";
      item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
      item.show();
      return;
    }

    if (pendingName) {
      item.text = `$(question) FER setup`;
      item.tooltip = `Studio wants to bind project "${pendingName}"\nPick a folder in the prompt (or FER sidebar Projects list)\nPort 127.0.0.1:${port}`;
      item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      item.show();
      return;
    }

    if (session) {
      item.text = `$(plug) FER :${port}`;
      item.tooltip = `FER bridge on 127.0.0.1:${port}\nStudio plugin connected as "${session.projectName}"\nClick for status`;
      item.backgroundColor = undefined;
    } else {
      item.text = `$(debug-disconnect) FER :${port}`;
      item.tooltip = `FER bridge on 127.0.0.1:${port}\nStudio plugin not connected — open the FER panel in Studio and Connect\nClick for status`;
      item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    }
    item.show();
  };

  const unsubSession = server.onSessionChange(() => {
    refresh();
  });
  const unsubPending = server.onProjectPending(() => {
    refresh();
  });

  refresh();

  return {
    refresh,
    setBusy: (label) => {
      busy = label;
      refresh();
    },
    dispose: () => {
      unsubSession();
      unsubPending();
      item.dispose();
    },
  };
}
