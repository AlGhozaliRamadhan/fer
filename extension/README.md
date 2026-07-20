FER extension/
--------------

VS Code extension + local bridge server for FER, a Roblox Studio plugin
pair that bootstraps an existing Roblox game into git-friendly files.

TypeScript, strict mode. Node >= 20.

Build

    cd extension
    npm install
    npm run typecheck       # tsc --noEmit -p .
    npm run build           # tsc -p . → out/

Layout

    src/protocol/       wire-format types (messages.ts, errors.ts)
    src/server/         local WebSocket/HTTP bridge server
    src/commands/       fer init / pull / push / status
    src/writer/         filesystem writer (pre-escaped paths from plugin)

Phase status is tracked in adr/0013-implementation-phases.md.