/**
 * VS Code extension entrypoint — Phase 3–5 (ADR-0013).
 *
 * Owns the extension lifecycle: starts the loopback bridge server
 * (ADR-0001/0002/0009), wires the four v1 commands (ADR-0005) plus
 * the registry helpers added by ADR-0015, status bar (Phase 5), and
 * tears everything down on deactivate.
 */
import * as vscode from "vscode";
import { getWorkspaceRoot, readConfig } from "./config";
import { runInit } from "./commands/init";
import { runPull } from "./commands/pull";
import { runPush } from "./commands/push";
import { runStatus } from "./commands/status";
import {
  bindProjectToFolder,
  runAddProject,
  runRemoveProject,
} from "./commands/projects";
import { BridgeServer, type PendingProjectEvent } from "./server/BridgeServer";
import { PullOrchestrator } from "./server/PullOrchestrator";
import { PushOrchestrator } from "./server/PushOrchestrator";
import { Writer } from "./writer/Writer";
import { createStatusBar, type StatusBarHandle } from "./ui/statusBar";
import { FerTreeDataProvider } from "./ui/activityBar";
import { ProjectRegistry } from "./server/ProjectRegistry";
import { createHandshakeResolver } from "./server/handshakeResolver";

let server: BridgeServer | undefined;
let statusBar: StatusBarHandle | undefined;
let treeDataProvider: FerTreeDataProvider | undefined;
let registry: ProjectRegistry | undefined;
/** Mirrors `.fer/config.json`'s projectName for the sync handshake path. */
let cachedProjectName: string | undefined;
/** One sync op at a time — pull and push both race on the same project root. */
let syncInFlight = false;
/** Prevent stacking multiple quick-picks for the same pending hello. */
let pendingPromptInFlight = false;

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

function refreshUi(): void {
  statusBar?.refresh();
  treeDataProvider?.refresh();
}

/**
 * ADR-0015 / ADR-0016: plugin connected with an unknown project/place —
 * hold the socket and offer create/open bind options (GitHub-style hub).
 */
function attachPendingHandler(
  br: BridgeServer,
  reg: ProjectRegistry,
  log: (line: string) => void,
): void {
  br.onProjectPending(async (event: PendingProjectEvent) => {
    if (pendingPromptInFlight) {
      return;
    }
    pendingPromptInFlight = true;
    statusBar?.refresh();
    treeDataProvider?.refresh();

    try {
      const openRoot = getWorkspaceRoot();
      const rootConfig = openRoot ? await readConfig(openRoot) : undefined;
      const known = reg.list();
      const placeId = event.placeId && event.placeId > 0 ? event.placeId : undefined;
      const bindOpts = placeId ? { placeId } : undefined;
      const isCreate = event.intent === "create";
      const placeLabel = placeId
        ? `${event.placeName ?? "place"} (#${placeId})`
        : event.requestedName;

      type PendingChoice = {
        label: string;
        description: string;
        detail?: string;
        run: () => Promise<void>;
      };

      const choices: PendingChoice[] = [];

      // Prefer binding the open folder when it isn't already another project.
      const canUseOpen =
        !!openRoot &&
        (!rootConfig ||
          rootConfig.projectName === event.requestedName ||
          (placeId !== undefined && rootConfig.placeId === placeId));

      if (canUseOpen && openRoot) {
        choices.push({
          label: isCreate
            ? `$(repo-create) Create project here as "${event.requestedName}"`
            : `$(folder-active) Use current folder as "${event.requestedName}"`,
          description: openRoot,
          detail: rootConfig
            ? "Config already matches — accept this connection"
            : placeId
              ? `Creates .fer/config.json bound to place ${placeId}`
              : "Creates .fer/config.json and registers the project",
          run: async () => {
            await bindProjectToFolder(reg, event.requestedName, openRoot, log, bindOpts);
            await refreshProjectName();
            br.resolvePending(event.requestedName);
            log(`user bound pending project to current workspace`);
            refreshUi();
          },
        });
      }

      // Prefer registry match by placeId first (ADR-0016).
      const byPlace = placeId ? reg.lookupByPlaceId(placeId) : undefined;
      if (byPlace && !(openRoot && pathsEqual(byPlace.workspacePath, openRoot))) {
        choices.push({
          label: `$(repo) Open place-bound project "${byPlace.projectName}"`,
          description: byPlace.workspacePath,
          detail: `Known for placeId ${placeId} — opens folder; reconnect after load`,
          run: async () => {
            try {
              await bindProjectToFolder(
                reg,
                event.requestedName,
                byPlace.workspacePath,
                log,
                bindOpts,
              );
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              br.rejectPending(message, event.requestedName);
              vscode.window.showErrorMessage(`FER: ${message}`);
              return;
            }
            br.rejectPending(
              `project bound at ${byPlace.workspacePath} — folder is opening; connect again from Studio`,
              event.requestedName,
            );
            vscode.window.showInformationMessage(
              `FER: bound "${event.requestedName}" to place ${placeId}. Opening folder — connect again from Studio when it loads.`,
            );
            await vscode.commands.executeCommand(
              "vscode.openFolder",
              vscode.Uri.file(byPlace.workspacePath),
              false,
            );
          },
        });
      }

      for (const entry of known) {
        if (openRoot && pathsEqual(entry.workspacePath, openRoot)) {
          continue;
        }
        if (byPlace && pathsEqual(entry.workspacePath, byPlace.workspacePath)) {
          continue;
        }
        const isExactName = entry.projectName === event.requestedName;
        choices.push({
          label: isExactName
            ? `$(repo) Use registered "${entry.projectName}"`
            : `$(repo) Rebind "${event.requestedName}" → "${entry.projectName}"'s folder`,
          description: entry.workspacePath,
          detail: isExactName
            ? "Writes config if needed, opens that folder — reconnect from Studio after"
            : "Points this Studio place/name at a known path, then opens it",
          run: async () => {
            try {
              await bindProjectToFolder(
                reg,
                event.requestedName,
                entry.workspacePath,
                log,
                bindOpts,
              );
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              br.rejectPending(message, event.requestedName);
              vscode.window.showErrorMessage(`FER: ${message}`);
              return;
            }
            br.rejectPending(
              `project bound at ${entry.workspacePath} — folder is opening; connect again from Studio`,
              event.requestedName,
            );
            log(
              `user chose registered path ${entry.workspacePath} for "${event.requestedName}" — reconnect after folder opens`,
            );
            vscode.window.showInformationMessage(
              `FER: bound "${event.requestedName}". Opening folder — connect again from Studio when it loads.`,
            );
            await vscode.commands.executeCommand(
              "vscode.openFolder",
              vscode.Uri.file(entry.workspacePath),
              false,
            );
          },
        });
      }

      choices.push({
        label: isCreate
          ? "$(folder-opened) Create project in a different folder…"
          : "$(folder-opened) Pick a different folder…",
        description: "Choose any folder on disk (writes .fer/config.json)",
        run: async () => {
          const result = await runAddProject(reg, log, {
            preferredName: event.requestedName,
            writeConfigIfMissing: true,
            placeId,
          });
          if (!result) {
            br.rejectPending(
              `no workspace chosen for "${event.requestedName}" — connect again`,
              event.requestedName,
            );
            return;
          }
          if (result.projectName !== event.requestedName) {
            try {
              await bindProjectToFolder(
                reg,
                event.requestedName,
                result.workspacePath,
                log,
                bindOpts,
              );
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              br.rejectPending(message, event.requestedName);
              vscode.window.showErrorMessage(`FER: ${message}`);
              return;
            }
          }
          await refreshProjectName();
          br.resolvePending(event.requestedName);
          refreshUi();
        },
      });

      choices.push({
        label: "$(close) Dismiss",
        description: "Drop the plugin connection",
        run: async () => {
          br.rejectPending(`dismissed by user`, event.requestedName);
          log(`user dismissed pending project "${event.requestedName}"`);
          refreshUi();
        },
      });

      const title = isCreate
        ? `FER: create project for ${placeLabel}`
        : `FER: open project for ${placeLabel}`;
      const picked = await vscode.window.showQuickPick(
        choices.map((c) => ({
          label: c.label,
          description: c.description,
          detail: c.detail,
          run: c.run,
        })),
        {
          title,
          placeHolder: placeId
            ? "Studio place wants a local folder — create or open one (like a new repo)"
            : "Studio connected with this name — pick a local folder",
          ignoreFocusOut: true,
        },
      );

      if (!picked) {
        br.rejectPending(`dismissed by user`, event.requestedName);
        log(`user dismissed pending project quick pick for "${event.requestedName}"`);
        refreshUi();
        return;
      }

      try {
        await picked.run();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log(`pending bind failed: ${message}`);
        if (br.hasPending) {
          br.rejectPending(message, event.requestedName);
        }
        vscode.window.showErrorMessage(`FER: could not bind project — ${message}`);
        refreshUi();
      }
    } finally {
      pendingPromptInFlight = false;
    }
  });
}

function pathsEqual(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
  return a === b || norm(a) === norm(b);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const channel = vscode.window.createOutputChannel("FER");
  const log = createLog(channel);

  registry = new ProjectRegistry(context.globalState);

  await refreshProjectName();

  // Warm the registry from the open workspace so the sidebar lists it
  // even if the user never ran fer.addProject (git-style: known when used).
  if (cachedProjectName) {
    const root = getWorkspaceRoot();
    if (root) {
      registry.register({ projectName: cachedProjectName, workspacePath: root });
    }
  }

  const resolver = createHandshakeResolver({
    registry,
    log,
    getWorkspaceRoot,
  });
  server = new BridgeServer(resolver, log);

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
  treeDataProvider = new FerTreeDataProvider(server, registry, () => cachedProjectName);
  const treeView = vscode.window.createTreeView("ferSidebar", { treeDataProvider });

  attachPendingHandler(server, registry, log);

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
      log(`projectName now ${cachedProjectName ?? "(none)"}`);

      const root = getWorkspaceRoot();
      if (cachedProjectName && root) {
        registry?.register({ projectName: cachedProjectName, workspacePath: root });
        log(`registered project "${cachedProjectName}" in global registry`);
      }

      // If a plugin is waiting for us, auto-bind now that the config exists.
      if (server?.hasPending && cachedProjectName) {
        const pendingName = server.pendingProjectName;
        if (pendingName === cachedProjectName || pendingName === undefined) {
          server.resolvePending(cachedProjectName);
          log(`resolved pending handshake as "${cachedProjectName}" after init`);
        }
      }
      refreshUi();
    }),
    vscode.commands.registerCommand("fer.pull", async () => {
      if (!server) {
        vscode.window.showErrorMessage("FER: bridge server is not running.");
        return;
      }
      if (server.hasPending) {
        vscode.window.showWarningMessage(
          "FER: finish project setup first — Studio is waiting to bind a project name.",
        );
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
        vscode.window.showErrorMessage(
          "FER: not a FER project — run 'FER: Init' or connect from Studio to set one up.",
        );
        return;
      }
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
      if (server.hasPending) {
        vscode.window.showWarningMessage(
          "FER: finish project setup first — Studio is waiting to bind a project name.",
        );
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
        vscode.window.showErrorMessage(
          "FER: not a FER project — run 'FER: Init' or connect from Studio to set one up.",
        );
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
    vscode.commands.registerCommand("fer.addProject", async () => {
      if (!registry) {
        return;
      }
      await runAddProject(registry, log);
      await refreshProjectName();
      refreshUi();
    }),
    vscode.commands.registerCommand(
      "fer.removeProject",
      async (projectNameOrItem?: string | vscode.TreeItem) => {
        if (!registry) {
          return;
        }
        let target: string | undefined;
        if (typeof projectNameOrItem === "string") {
          target = projectNameOrItem;
        } else if (projectNameOrItem && typeof projectNameOrItem.label === "string") {
          // Context menu on a Projects tree row.
          target = projectNameOrItem.label;
        } else if (
          projectNameOrItem &&
          projectNameOrItem.label &&
          typeof projectNameOrItem.label === "object" &&
          "label" in projectNameOrItem.label
        ) {
          target = String((projectNameOrItem.label as { label: string }).label);
        }
        if (!target) {
          const all = registry.list();
          if (all.length === 0) {
            vscode.window.showInformationMessage("FER: no projects registered.");
            return;
          }
          const pick = await vscode.window.showQuickPick(
            all.map((e) => ({
              label: e.projectName,
              description: e.workspacePath,
              value: e.projectName,
            })),
            { title: "FER: remove project", placeHolder: "Choose a project to unregister" },
          );
          target = pick?.value;
        }
        if (target) {
          await runRemoveProject(registry, target, log);
          refreshUi();
        }
      },
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(async () => {
      await refreshProjectName();
      if (cachedProjectName) {
        const root = getWorkspaceRoot();
        if (root) {
          registry?.register({ projectName: cachedProjectName, workspacePath: root });
        }
      }
      refreshUi();
      log(`workspace folders changed — projectName=${cachedProjectName ?? "(none)"}`);
    }),
  );

  log(`activated — projectName=${cachedProjectName ?? "(none; run FER: Init or connect from Studio)"}`);
}

export function deactivate(): void {
  statusBar?.dispose();
  statusBar = undefined;
  treeDataProvider?.dispose();
  treeDataProvider = undefined;
  registry = undefined;
  server?.stop();
  server = undefined;
}
