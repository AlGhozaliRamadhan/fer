/**
 * Partition items into ADR-0010 batches: max 200 items / 256 KiB of
 * serialized JSON, whichever hits first. A single oversized item rides
 * alone in its own batch (expected, not an error).
 *
 * Mirrors `plugin/src/engine/Batcher.lua` so both directions use the same
 * thresholds from `protocol/messages.ts`.
 */
import { MAX_BATCH_BYTES, MAX_BATCH_ITEMS } from "../protocol/messages";

export interface BatchPartition<T> {
  batchIndex: number;
  items: T[];
}

function encodedSize(items: unknown[]): number {
  return Buffer.byteLength(JSON.stringify(items), "utf8");
}

export function partitionBatches<T>(items: T[]): BatchPartition<T>[] {
  const batches: BatchPartition<T>[] = [];
  if (items.length === 0) {
    return batches;
  }

  let current: T[] = [];

  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
    batches.push({ batchIndex: batches.length, items: current });
    current = [];
  };

  for (const item of items) {
    if (current.length === 0) {
      current.push(item);
      if (encodedSize(current) > MAX_BATCH_BYTES) {
        flush();
      }
      continue;
    }

    current.push(item);
    const tooMany = current.length > MAX_BATCH_ITEMS;
    const tooBig = encodedSize(current) > MAX_BATCH_BYTES;
    if (tooMany || tooBig) {
      current.pop();
      flush();
      current.push(item);
      if (encodedSize(current) > MAX_BATCH_BYTES) {
        flush();
      }
    }
  }
  flush();
  return batches;
}
