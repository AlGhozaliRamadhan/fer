import * as vscode from "vscode";
import type { BridgeServer } from "../server/BridgeServer";
import type { ProjectRegistry, ProjectRegistryEntry } from "../server/ProjectRegistry";
import { workspaceExists } from "../server/ProjectRegistry";
import { getWorkspaceRoot, readConfig } from "../config";
import { readManifest } from "../writer/manifest";
import { readBaseline } from "../writer/baseline";

type ItemContext = "separator" | "action" | "status" | "project" | "empty" | "projects-header";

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
    if (description) {
      this.description = description;
    }
    if (command) {
      this.command = command;
    }
    if (context) {
      this.contextValue = context;
    }
  }
}

class FerSeparatorItem extends vscode.TreeItem {
  constructor() {
    super("", vscode.TreeItemCollapsibleState.None);
    this.contextValue = "separator";
  }
}

class FerProjectsHeaderItem extends vscode.TreeItem {
  constructor(expanded: boolean) {
    super(
      "Projects",
      expanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    this.contextValue = "projects-header";
    this.iconPath = new vscode.ThemeIcon("repo");
  }
}

export interface FerSidebarState {
  projectName?: string;
  port?: number;
  sessionConnected: boolean;
  pendingProjectName?: string;
  lastPullAt?: string;
  lastPullCount?: number;
  baselineCount?: number;
  baselineSyncAt?: string;
  syncInFlight: boolean;
  isFerProject: boolean;
  registryEntries: ProjectRegistryEntry[];
  workspaceMissing: Set<string>;
}

export class FerTreeDataProvider
  implements vscode.TreeDataProvider<vscode.TreeItem>, vscode.Disposable
{
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly state: FerSidebarState;
  private readonly unsubSession: () => void;
  private readonly unsubPending: () => void;

  constructor(
    private readonly server: BridgeServer,
    private readonly registry: ProjectRegistry,
    private readonly getProjectName: () => string | undefined,
  ) {
    this.state = {
      sessionConnected: false,
      syncInFlight: false,
      isFerProject: false,
      registryEntries: [],
      workspaceMissing: new Set<string>(),
    };
    this.unsubSession = server.onSessionChange(() => {
      void this.refresh();
    });
    this.unsubPending = server.onProjectPending((event) => {
      this.state.pendingProjectName = event.requestedName;
      void this.refresh();
    });
    void this.refresh();
  }

  async refresh(syncInFlight?: boolean): Promise<void> {
    const root = getWorkspaceRoot();
    this.state.projectName = this.getProjectName();
    this.state.port = this.server.port;
    this.state.sessionConnected = this.server.session !== undefined;
    this.state.pendingProjectName = this.server.hasPending
      ? this.server.pendingProjectName ?? this.state.pendingProjectName ?? "(pending)"
      : undefined;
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

    this.state.registryEntries = this.registry.list();
    const missing = new Set<string>();
    for (const entry of this.state.registryEntries) {
      if (!(await workspaceExists(entry.workspacePath))) {
        missing.add(entry.workspacePath);
      }
    }
    this.state.workspaceMissing = missing;
    this._onDidChangeTreeData.fire(undefined);
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.ProviderResult<vscode.TreeItem[]> {
    if (element instanceof FerProjectsHeaderItem) {
      return this.getProjectChildren();
    }
    return this.getRootChildren();
  }

  private getRootChildren(): vscode.TreeItem[] {
    // Pending setup takes priority — like an unconfigured git remote.
    if (this.state.pendingProjectName) {
      const items: vscode.TreeItem[] = [];
      items.push(
        new FerTreeItem(
          `Project setup needed`,
          "question",
          undefined,
          `Studio: "${this.state.pendingProjectName}"`,
          "status",
        ),
      );
      items.push(
        new FerTreeItem(
          "Choose a folder in the prompt",
          "info",
          undefined,
          "or expand Projects below",
          "status",
        ),
      );
      items.push(new FerSeparatorItem());
      items.push(new FerProjectsHeaderItem(true));
      return items;
    }

    if (!this.state.isFerProject) {
      const items: vscode.TreeItem[] = [];
      items.push(
        new FerTreeItem(
          "Not a FER project yet",
          "warning",
          undefined,
          "Init here, or connect from Studio",
        ),
        new FerTreeItem(
          "Initialize this folder",
          "new-folder",
          { command: "fer.init", title: "Init", arguments: [] },
          undefined,
          "action",
        ),
        new FerTreeItem(
          "Add / remember a project",
          "add",
          { command: "fer.addProject", title: "Add project", arguments: [] },
          undefined,
          "action",
        ),
      );
      items.push(new FerSeparatorItem());
      items.push(new FerProjectsHeaderItem(true));
      return items;
    }

    const items: vscode.TreeItem[] = [];

    items.push(
      new FerTreeItem(
        `Project: ${this.state.projectName ?? "(none)"}`,
        "symbol-folder",
        undefined,
        "Click for status",
      ),
    );

    if (this.state.syncInFlight) {
      items.push(
        new FerTreeItem("Syncing…", "sync~spin", undefined, "Pull or push in progress"),
      );
    }

    if (this.state.port !== undefined) {
      const label = this.state.sessionConnected ? "Studio: connected" : "Studio: not connected";
      const icon = this.state.sessionConnected ? "plug" : "debug-disconnect";
      items.push(
        new FerTreeItem(
          label,
          icon,
          undefined,
          this.state.sessionConnected
            ? `127.0.0.1:${this.state.port}`
            : "Open FER panel in Studio",
        ),
      );
    } else {
      items.push(
        new FerTreeItem("Bridge: offline", "debug-disconnect", undefined, "Check output for details"),
      );
    }

    items.push(
      new FerTreeItem(
        this.state.lastPullAt ? `Last pull: ${formatTimeAgo(this.state.lastPullAt)}` : "Last pull: never",
        "history",
        undefined,
        this.state.lastPullCount !== undefined ? `${this.state.lastPullCount} items` : undefined,
      ),
    );

    if (this.state.baselineCount !== undefined) {
      items.push(
        new FerTreeItem(
          `Baseline: ${this.state.baselineCount} script(s)`,
          "file-text",
          undefined,
          this.state.baselineSyncAt ? formatTimeAgo(this.state.baselineSyncAt) : undefined,
        ),
      );
    } else {
      items.push(new FerTreeItem("Baseline: none", "file-text", undefined, "Pull first"));
    }

    items.push(new FerSeparatorItem());

    items.push(
      new FerTreeItem(
        "Pull from Studio",
        "arrow-down",
        { command: "fer.pull", title: "Pull", arguments: [] },
        undefined,
        "action",
      ),
      new FerTreeItem(
        "Push to Studio",
        "arrow-up",
        { command: "fer.push", title: "Push", arguments: [] },
        undefined,
        "action",
      ),
      new FerTreeItem(
        "Show Status",
        "info",
        { command: "fer.status", title: "Status", arguments: [] },
        undefined,
        "action",
      ),
    );

    items.push(new FerSeparatorItem());
    items.push(new FerProjectsHeaderItem(false));

    return items;
  }

  private getProjectChildren(): vscode.TreeItem[] {
    const items: vscode.TreeItem[] = [];
    const wsRoot = getWorkspaceRoot();
    const activeSessionName = this.server.session?.projectName;
    const pendingName = this.state.pendingProjectName;

    if (this.state.registryEntries.length === 0) {
      items.push(
        new FerTreeItem(
          "(no projects registered)",
          "info",
          undefined,
          "Add one, or connect from Studio",
          "empty",
        ),
      );
    } else {
      for (const entry of this.state.registryEntries) {
        const missing = this.state.workspaceMissing.has(entry.workspacePath);
        const openHere =
          wsRoot !== undefined && pathsEqual(entry.workspacePath, wsRoot);
        const sessionHere = activeSessionName === entry.projectName;
        const pendingHere = pendingName === entry.projectName;

        let icon = "folder";
        if (missing) {
          icon = "warning";
        } else if (sessionHere) {
          icon = "plug";
        } else if (openHere) {
          icon = "folder-active";
        } else if (pendingHere) {
          icon = "question";
        }

        let description = entry.workspacePath;
        if (missing) {
          description = "(folder missing on disk)";
        } else if (sessionHere) {
          description = "connected";
        } else if (openHere) {
          description = "open in workspace";
        } else if (pendingHere) {
          description = "awaiting bind";
        }

        items.push(
          new FerTreeItem(
            entry.projectName,
            icon,
            {
              command: "vscode.openFolder",
              title: "Open project folder",
              arguments: [vscode.Uri.file(entry.workspacePath)],
            },
            description,
            "project",
          ),
        );
      }
    }

    items.push(new FerSeparatorItem());
    items.push(
      new FerTreeItem(
        "+ Add project",
        "add",
        { command: "fer.addProject", title: "Add project", arguments: [] },
        undefined,
        "action",
      ),
      new FerTreeItem(
        "− Remove project",
        "trash",
        { command: "fer.removeProject", title: "Remove project", arguments: [] },
        undefined,
        "action",
      ),
    );

    return items;
  }

  dispose(): void {
    this.unsubSession();
    this.unsubPending();
  }
}

function pathsEqual(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
  return a === b || norm(a) === norm(b);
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
