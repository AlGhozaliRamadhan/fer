# FER ignored properties (writer layer)

Source of truth for the third filtering layer described in
`docs/ignored-services.md`'s table: **fields visited but omitted from
disk** by the Phase 3 writer (`extension/src/writer/`). See ADR-0006
(deterministic output) for why this layer exists at all — a `fer pull`
that writes volatile/churny fields breaks the zero-line-diff guarantee
on a no-op pull.

## Relationship to the plugin's property allowlist

The plugin (`plugin/src/core/Properties.lua`, Phase 2, ADR-0012) already
gates everything by a small **allowlist** before it ever goes on the
wire — see `docs/ignored-services.md`'s "Property allowlist" section for
the full list. Two names are hard-excluded there and never reach the
wire at all:

- `UniqueId` — regenerates per session/copy; pure churn.
- `SourceAssetId` — asset-pipeline bookkeeping, not game content.

`Name` is never serialized into `properties` either — it lives in
`originalName` / the escaped path instead.

Because the wire-level allowlist is already narrow and curated (spatial,
visual, and behavioral properties a developer actually wants tracked —
`Position`, `Color`, `Text`, and so on), there is currently **no
additional property the writer needs to drop** on top of what Phase 2
already excludes. This file exists so that changes found during Phase
6's real-world test have a documented place to land, per ADR-0006's
consequence: "every volatile property discovered gets added there, with
an ADR if the change is non-obvious."

## Writer-layer exclusions (current)

None yet. If Phase 6 (real-world test against an actual Studio place)
turns up a property that made it through the Phase 2 allowlist but is
still volatile in practice (e.g. something that reads as JSON-safe but
changes on every Studio session with no underlying content change), add
it here as a row and have the writer drop it before serializing, rather
than filtering it upstream in the plugin — keeping this layer's job
distinct from the wire-level allowlist's.

| Property | Reason | Added |
|---|---|---|
| _(none yet)_ | | |

## Non-properties also never written

Not properties, but worth restating here since they're adjacent
concerns the writer must not defeat:

- Script `Source` never gets a redundant copy in a sidecar — it's the
  file content itself (`docs/naming-convention.md`).
- `NumberSequence` / `ColorSequence` typed values are dropped at the
  plugin's `encodeValue` step (Phase 2) — not writer-layer, noted here
  only to avoid re-adding them as a "missing property" later without
  checking why they're absent.
