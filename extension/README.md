# FER extension

VS Code extension + local bridge server for FER — bootstrap an existing
Roblox game into git-friendly files (explicit pull/push, no live sync).

TypeScript, strict mode. Node ≥ 20.

## Build

```bash
cd extension
npm install
npm run typecheck       # tsc --noEmit -p .
npm run build           # tsc -p . → out/
npm test                # offline unit tests (no Studio)
npm run watch           # optional continuous compile
npm run mock-plugin -- --project my-game   # mock Studio client (extension must be running)
```

## Run (Extension Development Host)

Open this folder and use **Run FER Extension** (F5), or see
`docs/installation.md` for the full Studio + extension flow.

## Layout

```
src/extension.ts     activate / deactivate, command wiring, status bar
src/config.ts        .fer/config.json read/write
src/protocol/        wire-format types (messages.ts, errors.ts)
src/server/          bridge, pull/push orchestrators, collector, batching
src/commands/        init / pull / push / status
src/writer/          filesystem writer + pull-manifest + script baseline
src/ui/              status bar + user-facing error hints (Phase 5)
```

## Commands (Command Palette, category **FER**)

| Command | What it does |
|---|---|
| **Init** | Write `.fer/config.json` with project name + protocol version |
| **Pull** | Stream Studio DataModel → files (plugin connected) |
| **Push** | Send changed *script* sources → Studio (after a pull) |
| **Status** | Short toast + full report in FER Output channel |
| **Show Output** | Reveal the FER log |

Status bar (left): bound port and plugin connection (ADR-0009). Click → Status.

## v1 limits

- Push is **script content only** (not properties/attributes/instances).
- One bridge session at a time; one pull/push at a time.
- No live/continuous sync (ADR-0003).

Phase status: `adr/0013-implementation-phases.md`.
