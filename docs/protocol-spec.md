# FER bridge protocol — v1

Authoritative spec, finalized in Phase 1. Implements the decisions in
ADR-0002 (transport), ADR-0009 (connection lifecycle), and ADR-0010
(batch framing). If `extension/src/protocol/*.ts` and this doc ever
disagree, this doc wins and the code has a bug.

## Transport

WebSocket, bound to `127.0.0.1` only, never `0.0.0.0` (ADR-0002).
Default port `34873`, fallback range `34873`–`34877` (ADR-0009) — see
that ADR for the port-probing algorithm both sides run.

On the Studio plugin side, this is Roblox's native Studio WebSocket
support, added October 2025:

```lua
local ws = HttpService:CreateWebStreamClient(Enum.WebStreamClientType.WebSocket, {
	Url = "ws://127.0.0.1:34873",
})
ws.MessageReceived:Connect(onMessage)
ws:Send(HttpService:JSONEncode(message))
```

Platform ceiling to remember: a plugin may have at most 4
WebStreamClients open at once, shared with SSE. FER uses exactly 1.
This feature is Studio-only — `CreateWebStreamClient` calls are blocked
in a live experience, which is fine since the plugin never runs there.

## Envelope

Every message is a single JSON object, one per WebSocket frame. Every
message carries `protocolVersion` (integer, currently `1`) except that
the field is still required even on `hello`, where it states the
version the *plugin* speaks. A version mismatch is rejected via `error`
(code `PROTOCOL_VERSION_UNSUPPORTED`), not silently downgraded — no
negotiation in v1, exact match only.

Every message after a successful handshake carries `sessionToken`
(string). `hello` is the only message that omits it, since it doesn't
exist yet.

## Project identity

`fer init` (or connection-driven setup, ADR-0015/0016) writes
`.fer/config.json` in the **target project** (the user's game repo FER
is being used on — not this tool's own repo):

```json
{ "projectName": "my-game", "protocolVersion": 1, "placeId": 123456789 }
```

`placeId` is optional. When present (published Roblox place), it is the
stable key for binding; `projectName` is the human label. Unpublished
places omit `placeId` and use `projectName` only (ADR-0016).

Handshake is **connection-driven** (ADR-0015): missing config or unknown
name/place does **not** hard-reject — the extension may hold a pending
session and prompt the user to create/open a folder. `PROJECT_NAME_MISMATCH`
is reserved for an **active conflict** (open folder's config already
belongs to a different name/place). Push diffing does **not** grow
`config.json` — it uses separate files: `.fer/pull-manifest.json` and
`.fer/script-baseline.json`.

## Handshake

**`hello`** (plugin → extension)
```ts
{
  type: "hello",
  protocolVersion: 1,
  projectName: string,
  pluginVersion: string,
  placeId?: number,       // game.PlaceId when published; omit or 0 if unpublished
  placeName?: string,     // game.Name at connect time (display)
  intent?: "connect" | "create"  // UX hint for pending UI only
}
```

Optional fields are additive (no protocol version bump). Older peers
omit or ignore them.

**`hello_ack`** (extension → plugin) — success only
```ts
{ type: "hello_ack", protocolVersion: 1, sessionToken: string, projectName: string }
```

On handshake **failure** the extension sends `error` (see Errors below)
and closes the connection — no `hello_ack`. Failure cases: version
mismatch, active project name/place conflict, or a session already
active (ADR-0009). Unknown projects become a **pending** session (socket
held, no `hello_ack` yet) until the user binds a folder (ADR-0015).

## Pull

**`pull_request`** (extension → plugin) — starts a pull
```ts
{ type: "pull_request", protocolVersion: 1, sessionToken: string, requestId: string, root: string }
```
`root` defaults to `"game"`. Walk scope under that root (allowlist, path
excludes, unrepresentable stubs) is defined in `docs/ignored-services.md`
(ADR-0011, ADR-0012). Unresolvable `root` → `error` with code `INVALID_ROOT`.

**`pull_batch`** (plugin → extension) — streamed, see Batching below
```ts
{
  type: "pull_batch", protocolVersion: 1, sessionToken: string,
  requestId: string, batchIndex: number, totalBatches: number,
  items: PullItem[]
}
```

**`pull_batch_ack`** (extension → plugin) — after each batch is durably
written to disk (ADR-0010)
```ts
{ type: "pull_batch_ack", protocolVersion: 1, sessionToken: string, requestId: string, batchIndex: number }
```

**`pull_complete`** (plugin → extension) — end of stream
```ts
{ type: "pull_complete", protocolVersion: 1, sessionToken: string, requestId: string, itemCount: number }
```

**`PullItem`** shape (each entry in `pull_batch.items`):
```ts
{
  path: string,                 // filesystem path per docs/naming-convention.md, already escaped
  kind: "script" | "folder" | "instance" | "unrepresentable",
  className: string,
  source?: string,               // script kinds only
  properties?: Record<string, unknown>,
  attributes?: Record<string, unknown>,
  originalName: string,          // un-escaped Roblox name, see naming-convention.md
  siblingOrder?: number,         // present only when a collision suffix was applied
  needsManualExport?: boolean    // "unrepresentable" kind only
}
```

## Push

**`push_request`** (extension → plugin) — starts a push
```ts
{ type: "push_request", protocolVersion: 1, sessionToken: string, requestId: string, totalBatches: number, totalItems: number }
```

**`push_batch`** (extension → plugin) — streamed
```ts
{
  type: "push_batch", protocolVersion: 1, sessionToken: string,
  requestId: string, batchIndex: number, totalBatches: number,
  items: PushItem[]
}
```
`PushItem` is `{ path: string, source: string }` — v1 push only ever
sends changed *script* content (see Phase 4 in the build instructions);
non-script property/attribute pushback is not in v1's scope.

**`push_batch_ack`** (plugin → extension) — after each batch is applied
```ts
{
  type: "push_batch_ack", protocolVersion: 1, sessionToken: string,
  requestId: string, batchIndex: number,
  applied: string[],             // paths successfully applied
  errors: { path: string, code: string, message: string }[]
}
```

**`push_complete`** (extension → plugin) — end of stream
```ts
{ type: "push_complete", protocolVersion: 1, sessionToken: string, requestId: string }
```

## Batching rules (ADR-0010)

Applies identically to `pull_batch` and `push_batch`:

- Max **200 items** per batch.
- Max **256 KiB** of serialized JSON payload per batch.
- Whichever limit is hit first ends the batch — a single oversized item
  (e.g. a very long script) may end up alone in its own batch if it
  already exceeds 256 KiB by itself; that's expected, not an error.
- A sender must not have more than **3 unacknowledged batches**
  in flight per `requestId`. Wait for `pull_batch_ack`/`push_batch_ack`
  before sending a 4th.
- If no ack arrives within **10 seconds**, the sender should treat the
  connection as stalled, surface an error to the user, and abandon the
  in-progress request (a fresh `pull`/`push` starts a new `requestId`;
  there's no partial-resume in v1).

## Errors

```ts
{
  type: "error", protocolVersion: 1, sessionToken?: string,
  code: ErrorCode, message: string, path?: string,
  details?: Record<string, unknown>
}
```
`sessionToken` is omitted for handshake-time errors (no session exists
yet). `details` carries structured extra context (e.g.
`PROTOCOL_VERSION_UNSUPPORTED` includes `{ expected: 1, received: 2 }`).

### Error codes

| Code | Meaning |
|---|---|
| `PROTOCOL_VERSION_UNSUPPORTED` | `hello.protocolVersion` doesn't match what the extension speaks. |
| `PROJECT_NAME_MISMATCH` | `hello.projectName` doesn't match `.fer/config.json`. |
| `SESSION_ALREADY_ACTIVE` | A session is already established; v1 allows exactly one (ADR-0009). |
| `AUTH_INVALID_TOKEN` | A post-handshake message carries a missing/stale/wrong `sessionToken`. |
| `UNKNOWN_REQUEST_ID` | A batch/ack references a `requestId` that isn't in flight. |
| `PATH_OUTSIDE_ROOT` | A path in a `push_batch` item resolves outside the project root. |
| `BATCH_TOO_LARGE` | A batch exceeds the thresholds above and can't be processed as-is. |
| `PERMISSION_MISSING_HTTP` | Studio's HTTP Requests permission isn't granted (plugin-side, pre-connect). |
| `PERMISSION_MISSING_SCRIPT_INJECTION` | Studio's Script Injection permission isn't granted. |
| `PULL_ALREADY_IN_PROGRESS` | A second `pull_request` arrives while one is still running. |
| `PUSH_APPLY_FAILED` | Reported per-item inside `push_batch_ack.errors`, not as a top-level `error`. |
| `INVALID_ROOT` | `pull_request.root` could not be resolved under the DataModel. |
| `INTERNAL_ERROR` | Unexpected failure on either side; `message` has details, not silently swallowed. |

This table is the stable contract the CLI's error messages are built
from (per the build instructions: "every error needs a stable code so
the CLI can give useful messages, not just raw text"). Adding a new
code is fine; renaming or removing one is a breaking protocol change
and needs a `protocolVersion` bump plus an ADR.

## Example sequence — a successful pull

```
plugin  → ext   hello { projectName: "my-game", pluginVersion: "0.1.0" }
ext     → plugin hello_ack { sessionToken: "a1b2..." }
ext     → plugin pull_request { requestId: "r1", root: "game" }
plugin  → ext   pull_batch { requestId: "r1", batchIndex: 0, totalBatches: 3, items: [...] }
ext     → plugin pull_batch_ack { requestId: "r1", batchIndex: 0 }
plugin  → ext   pull_batch { requestId: "r1", batchIndex: 1, totalBatches: 3, items: [...] }
ext     → plugin pull_batch_ack { requestId: "r1", batchIndex: 1 }
plugin  → ext   pull_batch { requestId: "r1", batchIndex: 2, totalBatches: 3, items: [...] }
ext     → plugin pull_batch_ack { requestId: "r1", batchIndex: 2 }
plugin  → ext   pull_complete { requestId: "r1", itemCount: 461 }
```

## Deviations from the build-instructions starting proposal

Tracked here per the "How to use this document" instruction. Full
reasoning is in the linked ADRs, not repeated here:

- Port/handshake/session details finalized — ADR-0009.
- Push restructured to match pull's request/batch/complete shape, plus
  a new `pull_batch_ack`/`push_batch_ack` backpressure mechanism on both
  directions — ADR-0010. `push_ack` from the original proposal no
  longer exists; it's `push_batch_ack`.
- Concrete batch thresholds (200 items / 256 KiB / 3 in-flight / 10s ack
  timeout) — ADR-0010.
- `error.details` added (optional structured context) — not itself
  ADR-worthy, but noted since it's a new field vs. the original
  `{ code, message, path? }` proposal.
