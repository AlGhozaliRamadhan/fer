/**
 * Deterministic JSON for on-disk sidecars — ADR-0006 requires a
 * zero-line diff for a no-op `fer pull`. `plugin/src/core/Protocol.lua`'s
 * `sortKeys` does the equivalent for wire messages; this is the writer's
 * counterpart for files written to disk.
 */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      out[k] = sortKeysDeep(v);
    }
    return out;
  }
  return value;
}

/** Pretty JSON with a trailing newline — stable, diff-friendly formatting. */
export function toJsonFile(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
