# plugin/

Roblox Studio plugin (Luau) — **Phase 2 pull + Phase 4 push**.

Connects to the VS Code extension bridge (or `dev/mock-bridge.mjs`), walks the
DataModel, streams `pull_batch` / `pull_complete`, and applies `push_batch`
script Source updates per `docs/protocol-spec.md`.

## Modules (`src/`)

| Folder | Module | Role |
|---|---|---|
|       | `init.server.lua` | Entry: toolbar + wire Client/UI |
|       | `UI.lua` | DockWidget panel |
| `core/` | `Config.lua` | Versions, ports, allowlist, batch limits |
| `core/` | `Protocol.lua` | Encode/decode + message builders |
| `core/` | `Naming.lua` | `%{XXXX}` escape, collisions, path join |
| `core/` | `Kind.lua` | className → kind / unrepresentable |
| `core/` | `Properties.lua` | Phase 2 property allowlist + attributes |
| `core/` | `Serializer.lua` | Instance → `PullItem` |
| `engine/` | `Batcher.lua` | 200 items / 256 KiB partitions |
| `engine/` | `Walker.lua` | Root resolve, DFS walk, paths, script path index |
| `engine/` | `PullSession.lua` | One pull at a time + backpressure |
| `engine/` | `PushSession.lua` | One push at a time — apply script Source |
| `engine/` | `Client.lua` | WebSocket probe, hello, dispatch |
| `engine/` | `Permissions.lua` | HTTP + Script Injection messaging |
| `engine/` | `ProjectSettings.lua` | Persist `plugin.projectName` via plugin settings |

Walk scope source of truth: `docs/ignored-services.md`.

## Load in Studio (local plugin)

1. Create a folder under your local plugins directory, e.g. Windows:  
   `%LOCALAPPDATA%/Roblox/Plugins/FER/`
2. Copy the contents of `plugin/src/` into that folder, preserving sub-folder structure:
   - `init.server.lua` → Script named `init` (or keep as the plugin entry Script)
   - `UI.lua` → **ModuleScript** named `UI`
   - `core/*.lua` → **ModuleScript** children under a `core/` Folder
   - `engine/*.lua` → **ModuleScript** children under an `engine/` Folder
3. Parent structure must be:

   ```
   FER/                  (Folder or Model — the plugin container)
     init.server.lua     (Script)
     UI                  (ModuleScript)
     core/               (Folder)
       Config            (ModuleScript)
       Protocol          (ModuleScript)
       Naming            (ModuleScript)
       Kind              (ModuleScript)
       Properties        (ModuleScript)
       Serializer        (ModuleScript)
     engine/             (Folder)
       Batcher           (ModuleScript)
       Walker            (ModuleScript)
       PullSession       (ModuleScript)
       PushSession       (ModuleScript)
       Client            (ModuleScript)
       Permissions       (ModuleScript)
       ProjectSettings   (ModuleScript)
   ```

   In Studio, ModuleScript names are the require names (no `.lua` suffix).
   `require(script.Parent.core.Config)` expects a Folder `core/` with ModuleScript `Config`.

4. Restart Studio or reload plugins.
5. Enable **HTTP Requests** and **Script Injection** for the FER plugin (Plugin Management).  
   Script Injection is required for `fer push` (setting `Script.Source`).

## Mock bridge (pull only; no extension)

```bash
node plugin/dev/mock-bridge.mjs --project my-game --port 34873
```

1. Run the mock (Node ≥ 20, no npm deps).
2. In Studio, open the FER panel, set project name to `my-game`, Connect.
3. Mock sends `pull_request` after `hello_ack`; plugin walks and streams batches.
4. Mock prints paths and acks each batch.

Options: `--project`, `--port`, `--root` (default `game`).

## Manual test checklist

### Pull
- [ ] HTTP permission denied → clear status / log (no silent hang)
- [ ] Empty project name → Connect refused
- [ ] Mock with matching project → Connect, `hello_ack`, pull runs to `pull_complete`
- [ ] Mock with wrong project → `PROJECT_NAME_MISMATCH`, connect fails
- [ ] Log shows batch progress (`pull_batch i/n`)
- [ ] Paths for scripts use `.server.lua` / `.client.lua` / `.lua`
- [ ] Instance named with `:` or `CON` → escaped path (`%{003A}`, `%{0043}ON`)
- [ ] Duplicate sibling names → `~2` suffix
- [ ] `Workspace.Camera` not present in pulled items
- [ ] CoreGui not present when root is `game`
- [ ] Terrain / MeshPart → `unrepresentable` + `needsManualExport`
- [ ] Second overlapping pull (if forced) → `PULL_ALREADY_IN_PROGRESS`
- [ ] Kill mock mid-pull → batch ack timeout, pull abandons
- [ ] Disconnect cleans session

### Push (needs VS Code extension, not mock-bridge)
- [ ] Script Injection denied → `PERMISSION_MISSING_SCRIPT_INJECTION` on push_request
- [ ] After pull + edit a `.server.lua` / `.client.lua` / `.lua` → `FER: Push` applies Source
- [ ] No local script changes → push reports nothing to push
- [ ] Unknown path / deleted instance → per-item `PUSH_APPLY_FAILED` in `push_batch_ack.errors`
- [ ] Overlapping pull during push (or reverse) → rejected with INTERNAL_ERROR

## Naming self-check (Studio command bar)

After the plugin is loaded you can sanity-check escape logic by requiring
`Naming` from a temporary Script sibling, or paste cases from
`docs/naming-convention.md`:

| Input | Escaped segment |
|---|---|
| `a:b` | `a%{003A}b` |
| `%` | `%{0025}` |
| `Foo.` | `Foo%{002E}` |
| `CON` | `%{0043}ON` |

## Permissions

| Permission | Pull | Push |
|---|---|---|
| HTTP Requests | Required | Required |
| Script Injection | Not required | Required |

## Out of scope here

- Creating new instances from disk-only files (v1 push only updates existing scripts)
- Non-script property/attribute pushback
- Filesystem writes (extension)
- `docs/ignored-properties.md` (writer layer; currently empty)
