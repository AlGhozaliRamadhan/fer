/**
 * Stable error codes for the FER bridge protocol.
 *
 * Source of truth: docs/protocol-spec.md, "Error codes" table. Keep
 * this list and that table in sync — adding a code is fine, renaming
 * or removing one is a breaking protocol change (bump PROTOCOL_VERSION
 * in messages.ts and write an ADR, per ADR-0002's versioning rule).
 */
export const ERROR_CODES = [
  "PROTOCOL_VERSION_UNSUPPORTED",
  "PROJECT_NAME_MISMATCH",
  "SESSION_ALREADY_ACTIVE",
  "AUTH_INVALID_TOKEN",
  "UNKNOWN_REQUEST_ID",
  "PATH_OUTSIDE_ROOT",
  "BATCH_TOO_LARGE",
  "PERMISSION_MISSING_HTTP",
  "PERMISSION_MISSING_SCRIPT_INJECTION",
  "PULL_ALREADY_IN_PROGRESS",
  "PUSH_APPLY_FAILED",
  "INVALID_ROOT",
  "INTERNAL_ERROR",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
