# Installation

FER has two parts: a Roblox Studio plugin and a VS Code extension. Not
shipped as a Marketplace package yet — this is for running from source
during development.

## Prerequisites

- Node.js ≥ 20
- Visual Studio Code (or compatible) with Extension Development Host
- Roblox Studio with plugin load support

## VS Code extension

```bash
cd extension
npm install
npm run typecheck
npm run build
```

### Load for development

1. Open the `extension/` folder in VS Code (or open the monorepo root and
   set the launch `cwd` accordingly).
2. **Run and Debug → "Run FER Extension"** (uses
   `extension/.vscode/launch.json`), or press F5.
3. A new Extension Development Host window opens with FER active.
4. Open your **game project folder** in that window (the folder that will
   hold `.fer/config.json` and pulled files).
5. Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`):
   - **FER: Init** — write `.fer/config.json` (project name)
   - **FER: Pull** — extract Studio → files (plugin must be connected)
   - **FER: Push** — send changed scripts → Studio
   - **FER: Status** — bridge / last pull / local script changes
   - **FER: Show Output** — open the FER log channel

### Status bar

When the extension is active, a **FER** item appears in the left status
bar:

| Appearance | Meaning |
|---|---|
| `FER :34873` (plug icon) | Bridge listening; Studio plugin connected |
| `FER :34873` (disconnect icon, warning tint) | Bridge up; plugin not connected |
| `FER offline` (error tint) | Could not bind ports 34873–34877 |
| `FER pull…` / `FER push…` | Sync in progress |

Click the item to run **FER: Status**. Bound port is also logged to the
**FER** Output channel on activation (ADR-0009).

## Studio plugin

1. Copy `plugin/src/` into a local plugins folder, e.g. Windows:  
   `%LOCALAPPDATA%/Roblox/Plugins/FER/`  
   Preserve the `core/` and `engine/` ModuleScript layout — see
   `plugin/README.md`.
2. Restart Studio or reload plugins.
3. In **Plugin Management**, enable for FER:
   - **HTTP Requests** (required for the WebSocket bridge)
   - **Script Injection** (required for **push** only)
4. Open the FER panel from the toolbar, set **project name** to the same
   string as `.fer/config.json`, click **Connect**.

## Typical first session

1. Extension Development Host → open game folder → **FER: Init** (`my-game`).
2. Studio → FER panel → project name `my-game` → Connect (status bar should show plug).
3. **FER: Pull** → files appear under the workspace (service folders).
4. Edit a `.server.lua` / `.client.lua` / `.lua` file.
5. **FER: Push** → Studio scripts update.
6. **FER: Status** → confirm no remaining local script changes.

## Offline tests and mocks (no Studio)

```bash
# Unit tests: batching, paths, writer, baseline, collector
cd extension && npm test

# Mock *plugin* (client) against a running extension bridge
cd extension && npm run mock-plugin -- --project my-game

# Mock *bridge* (server) for a real Studio plugin — pull by default
node plugin/dev/mock-bridge.mjs --project my-game --port 34873
# Optional: --no-auto-pull  (also acks push_batch if the extension sends push)
```

Full Studio acceptance checklist: `docs/phase6-acceptance.md`.

## Troubleshooting

| Symptom | What to check |
|---|---|
| `PROJECT_NAME_MISMATCH` | Same project name in Init and Studio panel |
| Status bar offline | Ports 34873–34877 free; FER Output channel |
| Plugin won't connect | HTTP Requests permission; extension window open |
| Push fails with permission | Script Injection enabled for the plugin |
| Nothing to push | Pull first (baseline); only script files are pushed |
