# FER pull walk scope

Source of truth for what the Studio plugin walks during `fer pull`.
Finalized in Phase 2 — see ADR-0011 (walk scope) and ADR-0012 (serialization).

This file is **not** the volatile-property list. Property omission on disk is
Phase 3 (`docs/ignored-properties.md`, not written yet). The plugin still uses
a small property allowlist when building `PullItem.properties` (ADR-0012).

## Three layers of filtering

| Layer | Effect | Mechanism |
|---|---|---|
| **Walk scope** | Instance never visited | Allowlist + path excludes |
| **Unrepresentable stub** | Visited, lossy marker | `kind: "unrepresentable"`, `needsManualExport: true` |
| **Ignored properties** | Visited, field omitted | Phase 3 writer (`docs/ignored-properties.md`) |

## Root resolution

`pull_request.root` is a dotted path from the DataModel:

| `root` | Resolves to |
|---|---|
| `""`, `"game"`, or omitted by caller as `"game"` | DataModel |
| `"game.ServerScriptService"` | That service |
| `"game.ReplicatedStorage.Modules"` | Nested instance |

Resolution: start at `game`, walk each segment with `FindFirstChild`. Failure
→ protocol error `INVALID_ROOT`.

## Allowlist (when root is DataModel)

Only these **direct children of DataModel** (matched by **Name**) are entered.
Every other DataModel child is skipped entirely.

```
Workspace
ReplicatedFirst
ReplicatedStorage
ServerScriptService
ServerStorage
StarterGui
StarterPack
StarterPlayer
Lighting
SoundService
Teams
MaterialService
Chat
```

When `root` is already a non-DataModel instance, the allowlist does **not**
apply — the whole subtree is walked (still subject to path excludes and
unrepresentable rules).

## Path excludes

Skip these instances (and descendants) under any walk:

| Path relative to DataModel | Reason |
|---|---|
| `Workspace.Camera` | Studio camera CFrame churn; not game content |

Matched by path segments from the resolved DataModel (name equality), not by
ClassName alone — so a user `Camera` model elsewhere is still pulled.

## Unrepresentable ClassNames

Still visited and emitted as stubs (ADR-0004). **Do not** put these on an
exclusion list.

```
Terrain
MeshPart
UnionOperation
NegateOperation
PartOperation
```

- Emit `kind: "unrepresentable"`, `needsManualExport: true`, `className`,
  `originalName`, and path.
- `Terrain`: emit one stub; do **not** walk Terrain internal children.

## Property allowlist (plugin Phase 2)

Safe names the plugin will attempt to read via `pcall` (non-exhaustive of
Studio; intentional). Instance/Ref-typed values are dropped even if listed.

```
Enabled, Disabled, Value, Text, PlaceholderText, Font, TextSize,
BrickColor, Color, Color3, Transparency, Material, Size, CFrame,
Position, Orientation, Anchored, CanCollide, Locked, Massless,
Name -- never serialized into properties (lives in originalName/path)
Image, ImageColor3, BackgroundColor3, BackgroundTransparency,
BorderSizePixel, ZIndex, LayoutOrder, SortOrder, FillDirection,
HorizontalAlignment, VerticalAlignment, Padding, TextColor3,
TextTransparency, TextWrapped, TextXAlignment, TextYAlignment,
ScrollBarThickness, CanvasSize, AutomaticSize, Visible, ClipsDescendants,
RunContext, RunContextEnabled
```

Attributes: all `GetAttributes()` entries whose values are JSON-safe
(string, number, boolean, or simple Vector3/Color3/UDim2/CFrame tables).

Never emit: `UniqueId`, `SourceAssetId`, binary strings, Instance refs.

Script `Source` → `PullItem.source` only.

## Extending this doc

- Adding an obvious Studio-only service to stay excluded (i.e. not allowlisting
  it): doc update is enough.
- Allowlisting a new content service, changing path excludes, or changing the
  unrepresentable set in a non-obvious way: prefer an ADR update or new ADR.
