/**
 * FER bridge protocol — v1 message types.
 *
 * Source of truth: docs/protocol-spec.md. Every type here should have
 * an exact counterpart there; if they disagree, the doc wins and this
 * file has a bug. See ADR-0002 (transport), ADR-0009 (connection
 * lifecycle), ADR-0010 (batch framing) for the reasoning.
 */
import type { ErrorCode } from "./errors";

/** Bump on any breaking schema change — see ADR-0002's versioning rule. */
export const PROTOCOL_VERSION = 1 as const;

/** Batching thresholds — ADR-0010. Both directions, both message kinds. */
export const MAX_BATCH_ITEMS = 200;
export const MAX_BATCH_BYTES = 256 * 1024; // 256 KiB, serialized JSON
export const MAX_INFLIGHT_BATCHES = 3;
export const BATCH_ACK_TIMEOUT_MS = 10_000;

/** Bridge connection — ADR-0009. */
export const DEFAULT_PORT = 34873;
export const PORT_FALLBACK_RANGE = [34873, 34874, 34875, 34876, 34877] as const;
export const HANDSHAKE_TIMEOUT_MS = 2_000;

/** Fields present on every message except `hello` (no session exists yet). */
interface Authenticated {
  sessionToken: string;
}

/** Fields present on literally every message. */
interface Envelope {
  protocolVersion: typeof PROTOCOL_VERSION;
}

// ---------------------------------------------------------------------------
// Handshake
// ---------------------------------------------------------------------------

/**
 * Plugin → extension handshake (ADR-0009, ADR-0015, ADR-0016).
 * Optional place fields are additive — older peers omit/ignore them.
 */
export interface HelloMessage extends Envelope {
  type: "hello";
  projectName: string;
  pluginVersion: string;
  /** game.PlaceId when published; omit or 0 if unpublished (ADR-0016). */
  placeId?: number;
  /** game.Name at connect time — display only. */
  placeName?: string;
  /** UX hint for pending UI copy; does not change wire accept rules. */
  intent?: "connect" | "create";
}

export interface HelloAckMessage extends Envelope, Authenticated {
  type: "hello_ack";
  projectName: string;
}

// ---------------------------------------------------------------------------
// Shared item shapes
// ---------------------------------------------------------------------------

export type InstanceKind = "script" | "folder" | "instance" | "unrepresentable";

/**
 * One instance in a pull_batch. `path` is the escaped filesystem path
 * per docs/naming-convention.md; `originalName` is the verbatim,
 * un-escaped Roblox instance name.
 */
export interface PullItem {
  path: string;
  kind: InstanceKind;
  className: string;
  source?: string;
  properties?: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  originalName: string;
  siblingOrder?: number;
  needsManualExport?: boolean;
}

/** One changed file in a push_batch. v1 only pushes script content. */
export interface PushItem {
  path: string;
  source: string;
}

export interface PushApplyError {
  path: string;
  code: ErrorCode;
  message: string;
}

// ---------------------------------------------------------------------------
// Pull — extension requests, plugin streams back
// ---------------------------------------------------------------------------

export interface PullRequestMessage extends Envelope, Authenticated {
  type: "pull_request";
  requestId: string;
  /** Defaults to "game". Walk scope: docs/ignored-services.md (ADR-0011). */
  root: string;
}

export interface PullBatchMessage extends Envelope, Authenticated {
  type: "pull_batch";
  requestId: string;
  batchIndex: number;
  totalBatches: number;
  items: PullItem[];
}

export interface PullBatchAckMessage extends Envelope, Authenticated {
  type: "pull_batch_ack";
  requestId: string;
  batchIndex: number;
}

export interface PullCompleteMessage extends Envelope, Authenticated {
  type: "pull_complete";
  requestId: string;
  itemCount: number;
}

// ---------------------------------------------------------------------------
// Push — extension streams, plugin applies and acks
// ---------------------------------------------------------------------------

export interface PushRequestMessage extends Envelope, Authenticated {
  type: "push_request";
  requestId: string;
  totalBatches: number;
  totalItems: number;
}

export interface PushBatchMessage extends Envelope, Authenticated {
  type: "push_batch";
  requestId: string;
  batchIndex: number;
  totalBatches: number;
  items: PushItem[];
}

export interface PushBatchAckMessage extends Envelope, Authenticated {
  type: "push_batch_ack";
  requestId: string;
  batchIndex: number;
  applied: string[];
  errors: PushApplyError[];
}

export interface PushCompleteMessage extends Envelope, Authenticated {
  type: "push_complete";
  requestId: string;
}

// ---------------------------------------------------------------------------
// Errors — can occur at any point, including pre-handshake
// ---------------------------------------------------------------------------

export interface ErrorMessage extends Envelope, Partial<Authenticated> {
  type: "error";
  code: ErrorCode;
  message: string;
  path?: string;
  details?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Directional unions — useful for exhaustive switches on each side
// ---------------------------------------------------------------------------

/** Messages the plugin sends to the extension. */
export type PluginToExtensionMessage =
  | HelloMessage
  | PullBatchMessage
  | PullCompleteMessage
  | PushBatchAckMessage
  | ErrorMessage;

/** Messages the extension sends to the plugin. */
export type ExtensionToPluginMessage =
  | HelloAckMessage
  | PullRequestMessage
  | PullBatchAckMessage
  | PushRequestMessage
  | PushBatchMessage
  | PushCompleteMessage
  | ErrorMessage;

/** Every message type in the protocol, either direction. */
export type FerMessage = PluginToExtensionMessage | ExtensionToPluginMessage;

// ---------------------------------------------------------------------------
// Small runtime helper — narrows a parsed message by its `type` field.
// Everything else here is compile-time only; this is the one bit of
// actual runtime logic, kept here so both sides share one implementation.
// ---------------------------------------------------------------------------

export function isMessageOfType<T extends FerMessage["type"]>(
  message: FerMessage,
  type: T,
): message is Extract<FerMessage, { type: T }> {
  return message.type === type;
}
