import * as vscode from "vscode";
import type { BridgeServer } from "../server/BridgeServer";
import { getWorkspaceRoot, readConfig } from "../config";
import { readManifest } from "../writer/manifest";
import { readBaseline } from "../writer/baseline";

type ItemContext = "separator" | "action" | "status" | "empty";

class FerTreeItem extends vscode.TreeItem {
  constructor(
    label: string,
    iconId: string,
    command?: vscode.Command,
    description?: string,
    context?: ItemContext,
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon(iconId);
    if (description) this.description = description;
    if (command) this.command = command;
    if (context) this.contextValue = context;
  }
}

class FerSeparatorItem extends vscode.TreeItem {
  constructor() {
    super("", vscode.TreeItemCollapsibleState.None);
    this.contextValue = "separator";
  }
}

export interface FerSidebarState {
  projectName?: string;
  port?: number;
  sessionConnected: boolean;
  lastPullAt?: string;
  lastPullCount?: number;
  baselineCount?: number;
  baselineSyncAt?: string;
  syncInFlight: boolean;
  isFerProject: boolean;
}

export class FerTreeDataProvider implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private state: FerSidebarState;
  private unsubSession: () => void;

  constructor(
    private server: BridgeServer,
    private getProjectName: () => string | undefined,
  ) {
    this.state = {
      sessionConnected: false,
      syncInFlight: false,
      isFerProject: false,
    };
    this.unsubSession = server.onSessionChange(() => this.refresh());
    this.refresh();
  }

  async refresh(syncInFlight?: boolean): Promise<void> {
    const root = getWorkspaceRoot();
    this.state.projectName = this.getProjectName();
    this.state.port = this.server.port;
    this.state.sessionConnected = this.server.session !== undefined;
    if (syncInFlight !== undefined) {
      this.state.syncInFlight = syncInFlight;
    }

    if (root) {
      const config = await readConfig(root);
      this.state.isFerProject = config !== undefined;
      this.state.projectName = config?.projectName ?? this.state.projectName;

      const manifest = await readManifest(root);
      if (manifest) {
        this.state.lastPullAt = manifest.lastPullAt ?? "unknown";
        this.state.lastPullCount = manifest.itemCount;
      } else {
        this.state.lastPullAt = undefined;
        this.state.lastPullCount = undefined;
      }

      const baseline = await readBaseline(root);
      if (baseline) {
        this.state.baselineCount = Object.keys(baseline.scripts).length;
        this.state.baselineSyncAt = baseline.lastSyncAt;
      } else {
        this.state.baselineCount = undefined;
        this.state.baselineSyncAt = undefined;
      }
    } else {
      this.state.isFerProject = false;
    }

    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(_element?: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem[]> {
    if (!this.state.isFerProject) {
      return [
        new FerTreeItem(
          "Not a FER project",
          "warning",
          undefined,
          "Run FER: Init first",
        ),
        new FerTreeItem(
          "Initialize Project",
          "new-folder",
          { command: "fer.init", title: "Init", arguments: [] },
          undefined,
          "action",
        ),
      ];
    }

    const items: vscode.TreeItem[] = [];

    items.push(new FerTreeItem(
      `Project: ${this.state.projectName ?? "(none)"}`,
      "symbol-folder",
      undefined,
      "Click for status",
    ));

    if (this.state.syncInFlight) {
      items.push(new FerTreeItem(
        "Syncing…",
        "sync~spin",
        undefined,
        "Pull or push in progress",
      ));
    }

    if (this.state.port !== undefined) {
      const label = this.state.sessionConnected
        ? `Studio: connected`
        : `Studio: not connected`;
      const icon = this.state.sessionConnected ? "plug" : "debug-disconnect";
      items.push(new FerTreeItem(
        label,
        icon,
        undefined,
        this.state.sessionConnected
          ? `127.0.0.1:${this.state.port}`
          : "Open FER panel in Studio",
      ));
    } else {
      items.push(new FerTreeItem(
        "Bridge: offline",
        "debug-disconnect",
        undefined,
        "Check output for details",
      ));
    }

    items.push(new FerTreeItem(
      this.state.lastPullAt
        ? `Last pull: ${formatTimeAgo(this.state.lastPullAt)}`
        : "Last pull: never",
      "history",
      undefined,
      this.state.lastPullCount !== undefined
        ? `${this.state.lastPullCount} items`
        : undefined,
    ));

    if (this.state.baselineCount !== undefined) {
      items.push(new FerTreeItem(
        `Baseline: ${this.state.baselineCount} script(s)`,
        "file-text",
        undefined,
        this.state.baselineSyncAt
          ? formatTimeAgo(this.state.baselineSyncAt)
          : undefined,
      ));
    } else {
      items.push(new FerTreeItem(
        "Baseline: none",
        "file-text",
        undefined,
        "Pull first",
      ));
    }

    items.push(new FerSeparatorItem());

    items.push(new FerTreeItem(
      "Pull from Studio",
      "arrow-down",
      { command: "fer.pull", title: "Pull", arguments: [] },
      undefined,
      "action",
    ));
    items.push(new FerTreeItem(
      "Push to Studio",
      "arrow-up",
      { command: "fer.push", title: "Push", arguments: [] },
      undefined,
      "action",
    ));
    items.push(new FerTreeItem(
      "Show Status",
      "info",
      { command: "fer.status", title: "Status", arguments: [] },
      undefined,
      "action",
    ));

    return items;
  }

  dispose(): void {
    this.unsubSession();
  }
}

function formatTimeAgo(isoString: string): string {
  const then = new Date(isoString).getTime();
  const now = Date.now();
  const diffMs = now - then;
  if (diffMs < 0) return "just now";
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
