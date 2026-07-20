# FER naming convention

Finalized in Phase 0. See ADR-0004 (sidecar JSON, not binary) and
ADR-0008 (escaping scheme) for the reasoning behind this. This document
is the source of truth the writer (`extension/src/writer`) implements
against — if the implementation and this doc disagree, this doc wins
and the implementation has a bug.

## File/folder mapping by instance kind

| Instance kind | On disk |
|---|---|
| `Script` | `<Name>.server.lua` |
| `LocalScript` | `<Name>.client.lua` |
| `ModuleScript` | `<Name>.lua` |
| Plain `Folder`, nothing else notable | `<Name>/` (directory, no sidecar) |
| `Folder`/`Model` needing properties or attributes preserved | `<Name>/` plus `init.meta.json` inside it |
| Leaf instance, no children, no source (`Part`, `*Value`, etc.) | `<Name>.meta.json`, no directory |
| Instance that can't be represented as JSON (mesh, union, terrain) | `<Name>.meta.json` with `"needsManualExport": true` |

A directory with an `init.meta.json` is *not* itself renamed — the meta
file lives inside the directory it describes, mirroring Rojo's
`init.meta.json` convention (chosen deliberately for familiarity to
anyone coming from Rojo).

## `.meta.json` shape

```json
{
  "className": "Model",
  "properties": { "...": "..." },
  "attributes": { "...": "..." },
  "needsManualExport": false,
  "originalName": "My:Weird Name.",
  "siblingOrder": 3
}
```

- `originalName` is always present and is the un-escaped, verbatim
  Roblox instance name — the escaping below is a filesystem concern
  only; `originalName` is what push uses to reconstruct the real name.
- `siblingOrder` is present whenever the instance's parent has more than
  one child sharing a post-escape filesystem name (see Collisions
  below), so push can restore Roblox's original sibling ordering.
- `needsManualExport: true` means `properties`/`attributes` may be
  partial or absent; a human needs to export that instance manually.

## Escaping scheme (ADR-0008)

FER instance names can contain characters that are illegal, reserved,
or ambiguous on real filesystems. A single, reversible transform
handles all of it:

**Illegal character set** (superset covering Windows/macOS/Linux):
`< > : " / \ | ? *` and control characters U+0000–U+001F.

**Rule**: any character in that set, or a literal `%`, is replaced with
`%{XXXX}` — an uppercase hexadecimal Unicode code point, minimum 4
digits, wrapped in braces so multi-digit code points (e.g. emoji) stay
unambiguous.

| Original | Escaped |
|---|---|
| `%` | `%{0025}` |
| `:` | `%{003A}` |
| `/` | `%{002F}` |
| `\` | `%{005C}` |
| `?` | `%{003F}` |
| `*` | `%{002A}` |
| `"` | `%{0022}` |
| `<` | `%{003C}` |
| `>` | `%{003E}` |
| `\|` | `%{007C}` |

**Trailing dot/space**: Windows rejects filenames ending in `.` or ` `.
Only the *trailing run* of such characters is escaped, e.g. `Foo.` →
`Foo%{002E}`, `Foo  ` → `Foo %{0020}` (only the final space).

**Windows-reserved device names** (`CON`, `PRN`, `AUX`, `NUL`,
`COM1`–`COM9`, `LPT1`–`LPT9`, case-insensitive, with or without an
extension): escape just the first character with the same scheme so the
name no longer matches the reserved literal. `CON` → `%{0043}ON`.

Decoding (used by `fer push` to recover the original Roblox name) scans
for `%{` ... `}` runs, parses the hex, and substitutes the code point
back in. Any `%` not immediately followed by `{` is a bug in a written
file, not a valid encoding — the writer should never produce that.

## Collisions

Roblox allows sibling instances with duplicate names; filesystems
generally don't, and the escaping above can also cause two originally-
distinct names to collide (rare, but possible with certain code-point
combinations), and case-insensitive filesystems can collide names that
only differ by case (`Item` vs `item`).

All three cases are handled the same way: the second and later
colliding siblings get a `~2`, `~3`, ... suffix appended to the
filesystem name (before the extension, if any — `Item~2.lua`). The
`siblingOrder` field in the corresponding `.meta.json` (or the parent's,
for extensionless directories) records original Roblox ordering so
`fer push` reconstructs it exactly, not just alphabetically.

## Related filtering (not naming)

This file only covers *naming*, not *content* filtering:

- Walk scope (allowlist / path excludes / unrepresentable classes):
  `docs/ignored-services.md` (Phase 2, ADR-0011 / ADR-0012) — **done**.
- Volatile-property exclusion list: `docs/ignored-properties.md` (Phase 3,
  ADR-0006) — not written yet.
