# ADR-0015: Connection-driven project setup with global project registry

- **Status**: Proposed
- **Date**: 2026-07-20

## Context

Currently, `fer init` is a mandatory gate before any Studio connection.
The user must:

1. Open a folder in VS Code
2. Run `fer init` and type a project name
3. Switch to Studio, open the FER plugin, type the *same* name again
4. Then connect

This is friction, especially for the "Studio-first" workflow where a user
loads their game in Studio first and wants to bootstrap a FER project
from there. It also means duplicating the project name across two UIs
with no sync mechanism.

The port-probing handshake (ADR-0009) already solves the "find the
extension" problem on the plugin side. The missing piece is: once the
plugin has found the extension, the extension shouldn't reject the
connection just because `.fer/config.json` doesn't exist yet. It should
guide the user through setup as part of the connection flow — similar to
how GitHub shows a list of known repos and lets you add one inline.

## Decision

Replace the `PROJECT_NAME_MISMATCH` hard-reject handshake with a
**connection-driven setup flow** backed by a global project registry:

### 1. Global project registry

The extension maintains a persistent `Map<projectName, workspacePath>` in
VS Code's `globalState` (extension context storage, not `.fer/config.json`).
This registry outlives any single workspace session and is the source of
truth for "do we know about this project?"

```ts
interface ProjectRegistry {
  /** projectName → absolute workspace folder path */
  entries: Record<string, string>;
}
```

Operations: `register(name, path)`, `unregister(name)`, `lookup(name)`,
`list()`. The registry is read on extension activation, mutated through
commands, and written back atomically.

### 2. Relaxed handshake

`BridgeServer.handleHello` changes from:

- No `.fer/config.json` → reject with `PROJECT_NAME_MISMATCH`
- Name mismatch → reject with `PROJECT_NAME_MISMATCH`

To:

- **Config exists + name matches** → immediate accept (existing fast path)
- **No config, but name is in global registry** → auto-create
  `.fer/config.json` at the registered path → accept
- **Name not in registry** → create a **pending session** (connected but
  project-unconfigured), fire a `project-pending` event, show VS Code UI

The `ProjectNameMismatch` error code is still used for the case where
a `.fer/config.json` exists and the hello name *clashes* with it (not
just missing — actively wrong for an already-initialized project).

A pending session has full WebSocket connectivity but the sidebar shows
"Project setup needed" instead of pull/push actions. The extension holds
the session open while the user picks or creates a project. If the user
dismisses the prompt without choosing, the session is closed gracefully.

### 3. Sidebar project list

The activity bar tree view (`FerTreeDataProvider`) gets a **Projects**
section showing every entry in the global registry with status:

- Project name + workspace folder path
- Currently active project highlighted (has an active session)
- Connect status indicator
- Action: click to open that folder as the workspace
- `+` button: "Add project" → pick folder, optionally set name (defaults
  to folder name), registers in the registry and optionally inits config

This replaces the "Not a FER project" dead-end in the current sidebar
with actionable choices.

### 4. Plugin-side simplification

The plugin's project name field remains but is pre-filled from
`ProjectSettings.getProjectName()` (existing persistence). The plugin
can connect without the user touching the field if it was previously
set and the extension recognizes the name.

Future (post-v1) possibility: the extension pushes the project name to
the plugin during setup, so the user never types it in Studio.

### 5. Retro-compat

`fer init` continues to work exactly as today — it writes
`.fer/config.json` and optionally registers the project in the global
registry. Existing users who init-first see no change. The new flow is
an additional path, not a replacement.

## Consequences

**Easier:**
- Studio-first workflow: open Studio, connect, get prompted in VS Code
  to pick a folder → done. No context-switching to init first.
- Single source of project name: once registered, the name lives in the
  global registry and plugin settings separately; no dual-typing required
  on subsequent sessions.
- Multi-project awareness: the sidebar shows all your FER projects, not
  just the current workspace.
- Lower onboarding friction: a new user can connect from Studio and be
  guided through setup, rather than hitting `PROJECT_NAME_MISMATCH`.

**Harder:**
- BridgeServer gains a new "pending" session state and a callback for
  unknown-project resolution — more complexity in what was a simple
  accept/reject handshake.
- Pending sessions that time out need cleanup (user dismisses prompt
  without choosing → close socket after a reasonable timeout).
- `.fer/config.json` can now be created automatically (during setup)
  rather than only through `fer init`. The config's semantics don't
  change, but its lifecycle does.
- Plugin-side push of project name from extension is deferred (needs
  a new message type or a protocol extension) — v1 keeps the manual
  field with auto-fill only.

**No change:**
- The wire protocol (`hello`/`hello_ack` message shapes) stays the
  same. Only the extension's handling of unknown names changes.
- One-session-at-a-time rule (ADR-0009) still applies.
- `PROJECT_NAME_MISMATCH` error code is kept for active-name-conflict
  cases.

## Alternatives considered

- **Status quo: init-first required** — rejected as too much friction
  for Studio-first users and the dual-typing problem.

- **Auto-derive project name from folder name on both sides** —
  rejected because the folder name on disk (VS Code side) and the
  Studio place name may differ; explicit naming avoids silent mismatches.

- **Drop project name from protocol entirely** — rejected because
  the name is still useful for multi-project awareness and as a
  human-readable identifier in the sidebar and logs. The issue was
  the *gate*, not the *name*.

- **Use a file-drop mechanism (extension writes to a known path,
  plugin reads it)** — rejected by ADR-0002 (no filesystem dependency
  on plugin side). Port-probing stays as the discovery mechanism.
