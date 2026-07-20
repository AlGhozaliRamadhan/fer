# Phase 0 — FER vs. `rojo syncback` vs. Azul

**Important caveat**: this comparison is built from public documentation,
READMEs, and DevForum threads (July 2026), *not* from hands-on runs
against a real place file — this build environment has no Roblox Studio
installation available. Phase 0's acceptance criterion calls for
actually running both tools against a real project; that step is a real
gap and is called out again at the bottom of this doc, not glossed over.

## `rojo syncback`

- Rojo's long-standing model is filesystem-as-source-of-truth: `rojo
  serve` pushes files into an open Studio session, `rojo build` produces
  a place/model file from files. `syncback` (added as a subcommand,
  invoked as `rojo syncback <project> --input <file.rbxl>`) is the
  newer, opposite-direction, on-demand command: it pulls instances out
  of an existing binary place/model file and writes them into an
  existing Rojo project's file structure.
- Configuration for syncback lives in the Rojo project file: which
  DataModel paths to ignore, which filesystem paths syncback must not
  touch (gitignore-style globs), and which properties to exclude per
  class.
- Documented limitations: instance-resolution conflicts when multiple
  instances in the source file could map to the same filesystem
  location; `Ref`-typed properties (e.g. `ObjectValue.Value`) pointing
  outside the synced subtree may not round-trip correctly; instances
  that are binary-only (Terrain data, MeshPart geometry) can only be
  represented as `.rbxm`/`.rbxmx`, not as text.
- Workflow shape: export a place file from Studio, run `syncback`
  against it offline, review the resulting diff, commit, then use
  `rojo serve` for ongoing live sync back into Studio. There's no live
  "pull straight from an open Studio session" step — syncback operates
  on an exported file.
- By design, Rojo does not sync Studio edits back to disk during normal
  `serve` operation — the filesystem is meant to stay authoritative so a
  stray Studio edit can't silently overwrite committed code.

## Azul

- Philosophically the inverse of Rojo: **Studio is the source of
  truth**, and the local filesystem mirrors what's in Studio, not the
  other way around.
- Two-way, continuous code sync, with a companion Studio plugin and
  full Luau-LSP support (autocomplete, type-checking) once connected.
- Deliberately avoids Rojo-style `model.json`/`meta.json` sidecars for
  encoding Studio state — lets Studio itself determine state, which its
  docs frame as a simpler, less ambiguous workflow than deciding a new
  script's parent/properties/attributes from files.
- Automatically generates a Rojo-compatible `sourcemap.json` so
  Luau-LSP and similar tooling work without extra setup.
- Workflow shape: run `azul` in the project folder, connect the
  companion plugin from Studio, start editing — either side. No
  explicit pull/push step; sync is continuous while both ends are open.
- DevForum reports surface edge cases from the continuous, two-way
  model: a file created directly in VS Code with "no mapping found"
  until it's touched from Studio first; stale references reported after
  editing a script that's part of a published package via the sync
  path. These read as the kind of conflict/ordering issues that live
  two-way sync tends to produce.

## Where FER differs, and why (justifying v1 scope)

- **vs. `rojo syncback`**: FER pulls straight from a live, open Studio
  session over the local bridge (ADR-0002) — no export-a-place-file
  step required to bootstrap. But FER deliberately does *not* attempt
  Rojo's live `serve` sync in either direction (ADR-0003); pull and
  push are explicit, one-shot operations, not a running sync loop.
- **vs. Azul**: Azul's continuous two-way mirror is the opposite of
  FER's model. FER's pull direction borrows Azul's premise (Studio's
  current state becomes the files) but stops there — it doesn't keep
  syncing. FER's push direction is closer to Rojo's philosophy for the
  moment after a push: the filesystem, managed by git, is what's
  authoritative until the next explicit push.
- **Non-representable instances**: Rojo's syncback falls back to binary
  `.rbxm`/`.rbxmx` (lossless, not diffable). Azul sidesteps the problem
  because Studio stays authoritative. FER's ADR-0004 takes a third
  path — sidecar JSON with an explicit `needsManualExport` stub — diffable
  and honest about the loss, at the cost of full fidelity for complex
  geometry.
- **Scope**: both tools are considerably broader (live sync, CI builds,
  sourcemap generation, multi-project configs). ADR-0005's four-command
  v1 surface is what keeps FER's phase timeline realistic; it is not
  trying to replace either tool for ongoing day-to-day development.

## Gap to close before Phase 6

This write-up has not been validated by actually running `rojo
syncback` or Azul against a real Roblox project — do that on a machine
with Roblox Studio installed before treating Phase 0 as fully closed,
and update this doc with anything that contradicts the docs-only
findings above.
