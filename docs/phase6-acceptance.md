# Phase 6 — Real-world / acceptance testing

Phase 6 proves the Phase 1–5 stack against real (or realistically mocked)
Studio data. This doc is the checklist; status is tracked in ADR-0013.

## What can run without Studio (done in-repo)

| Check | How |
|---|---|
| Unit tests (batch partition, paths, baseline, writer, collector, error hints) | `cd extension && npm test` |
| Synthetic pull item set | `test-fixtures/synthetic-pull-items.json` |
| Mock *plugin* client against real extension bridge | `cd extension && npm run mock-plugin -- --project <name>` (extension must be running) |
| Mock *bridge* server for real Studio plugin (pull only) | `node plugin/dev/mock-bridge.mjs --project <name>` |

These cover deterministic logic and wire framing. They do **not** replace
a live Studio permission/WebStreamClient run.

## Blocked on Studio (human checklist)

Requires Roblox Studio + a place file. Preferred fixture: build
`test-fixtures/sample-place.rbxl` (or `.rbxlx`) with at least:

- [ ] `ServerScriptService` Script + nested Folder + ModuleScript
- [ ] `ReplicatedStorage` ModuleScript
- [ ] `Workspace` Part (leaf `.meta.json`)
- [ ] Instance name containing `:` (escaping)
- [ ] Duplicate sibling names (collision `~2`)
- [ ] `Terrain` or `MeshPart` (`unrepresentable` / `needsManualExport`)
- [ ] Nothing under `CoreGui` / excluded services when root is `game`
- [ ] No `Workspace.Camera` in pull output

### A. Extension + plugin happy path

1. [ ] `npm install && npm run build` in `extension/`; F5 Extension Host
2. [ ] Open empty folder → **FER: Init** (`sample-game`) — also registers in global project list
3. [ ] Load `plugin/src` as local plugin; enable HTTP + Script Injection
4. [ ] FER panel project name `sample-game` → Connect  
      Status bar shows plug + port; Output logs session
5. [ ] **FER: Pull** → service folders on disk; zero errors
6. [ ] **FER: Pull** again with no Studio edits → **zero-line git diff** (ADR-0006)
7. [ ] Edit a `.server.lua` source → **FER: Status** lists the path
8. [ ] **FER: Push** → Studio script Source matches file
9. [ ] **FER: Push** again → nothing to push
10. [ ] Delete an instance in Studio → **FER: Pull** removes the file (pruning)

### A2. Connection-driven setup (ADR-0015)

1. [ ] Open a **non-FER** folder; Studio connects with a new name → VS Code quick pick offers "Use current folder" (git-style bind)
2. [ ] Accept → `.fer/config.json` written, session establishes, project appears under **Projects**
3. [ ] Disconnect; reconnect same name → fast-path (no prompt)
4. [ ] **FER: Add project** remembers another folder; sidebar lists both
5. [ ] Connect with a name that clashes with an *existing* `.fer/config.json` → `PROJECT_NAME_MISMATCH` (active conflict only)

### B. Negative / permission cases

11. [ ] Active name conflict (config exists, plugin claims other name) → `PROJECT_NAME_MISMATCH`, status bar disconnected
12. [ ] HTTP permission off → plugin surfaces `PERMISSION_MISSING_HTTP`
13. [ ] Script Injection off → push fails with `PERMISSION_MISSING_SCRIPT_INJECTION`
14. [ ] Disconnect mid-pull → extension surfaces timeout / failure (no hang forever)
15. [ ] Overlapping pull while push (or reverse) → clear rejection
16. [ ] Dismiss pending bind prompt → plugin gets clean error, socket closes

### C. Comparison gap (Phase 0)

16. [ ] Optionally run `rojo syncback` / Azul against the same place and note
      contradictions in `docs/phase0-comparison.md` (still docs-only until then)

### D. Volatile properties

17. [ ] If any property churns on no-op pull, add it to
      `docs/ignored-properties.md` and drop it in the writer (ADR-0006)

## Recording results

When a human completes the Studio checklist, update ADR-0013 Phase 6 row
to **Done** (or **Partial** with remaining items listed) and note the date
and Studio version in this file under **Results**.

## Results

| Date | Environment | Outcome | Notes |
|---|---|---|---|
| 2026-07-20 | Offline CI-less (`npm test`) | Pass | No Studio in build environment |
| _(pending)_ | Studio + sample place | — | |
