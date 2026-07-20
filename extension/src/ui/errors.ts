/**
 * User-facing messages for protocol ErrorCodes and common extension
 * failures (Phase 5 polish). Protocol codes are the stable contract
 * (docs/protocol-spec.md); this layer turns them into short, actionable
 * text for notifications and the Output channel.
 */
import type { ErrorCode } from "../protocol/errors";

const CODE_HINTS: Record<ErrorCode, string> = {
  PROTOCOL_VERSION_UNSUPPORTED:
    "Plugin and extension speak different protocol versions. Update both to the same FER release.",
  PROJECT_NAME_MISMATCH:
    "Studio plugin project name must match .fer/config.json. Fix the name in the FER panel, or re-run FER: Init.",
  SESSION_ALREADY_ACTIVE:
    "Another Studio plugin session is already connected. Disconnect it first (one session at a time).",
  AUTH_INVALID_TOKEN:
    "Session expired or invalid. Disconnect and reconnect the Studio plugin.",
  UNKNOWN_REQUEST_ID:
    "Bridge got a message for an unknown request. Retry the pull/push; if it persists, reconnect the plugin.",
  PATH_OUTSIDE_ROOT:
    "A path resolved outside the project folder. Check for '..' segments or a bad path on disk.",
  BATCH_TOO_LARGE:
    "A batch exceeded protocol limits (200 items / 256 KiB). Retry; if it persists, report a bug.",
  PERMISSION_MISSING_HTTP:
    "Enable HTTP Requests for the FER plugin in Studio Plugin Management.",
  PERMISSION_MISSING_SCRIPT_INJECTION:
    "Enable Script Injection for the FER plugin in Studio Plugin Management (required for push).",
  PULL_ALREADY_IN_PROGRESS: "A pull is already running. Wait for it to finish.",
  PUSH_APPLY_FAILED:
    "Studio could not apply one or more scripts. See the FER Output channel for per-path details.",
  INVALID_ROOT:
    "Pull root could not be resolved under the DataModel. Use the default root (game) unless you know the path exists.",
  INTERNAL_ERROR: "Unexpected bridge error. See the FER Output channel for details.",
};

/**
 * Formats a protocol-style `CODE: message` (or bare text) for the user.
 * Prefer the structured hint when we recognize the code; always keep the
 * original detail so nothing is lost.
 */
export function formatUserError(raw: string): string {
  const match = /^([A-Z][A-Z0-9_]+):\s*(.*)$/s.exec(raw.trim());
  if (match) {
    const code = match[1] as ErrorCode;
    const detail = match[2];
    const hint = CODE_HINTS[code];
    if (hint) {
      return detail ? `${hint} (${code}: ${detail})` : `${hint} (${code})`;
    }
  }
  return raw;
}

export function hintForCode(code: ErrorCode): string {
  return CODE_HINTS[code];
}
