/**
 * Drives one `fer push` over an established bridge session (Phase 4).
 *
 * Flow per docs/protocol-spec.md + ADR-0010:
 *   push_request → push_batch(es) with ≤3 unacked in flight → push_complete
 * Plugin acks each batch with applied/errors; we wait for acks before
 * releasing more batches. No partial-resume — a stall abandons the request.
 */
import * as crypto from "node:crypto";
import {
  PROTOCOL_VERSION,
  MAX_INFLIGHT_BATCHES,
  BATCH_ACK_TIMEOUT_MS,
  isMessageOfType,
  type FerMessage,
  type PushItem,
  type PushApplyError,
} from "../protocol/messages";
import type { BridgeSession } from "./BridgeServer";
import { partitionBatches } from "./batchPartition";

export type LogFn = (line: string) => void;

export interface PushResult {
  totalItems: number;
  batchCount: number;
  applied: string[];
  errors: PushApplyError[];
}

/** Ceiling so a stalled plugin doesn't hang a push forever (mirrors pull). */
const PUSH_TIMEOUT_MS = 5 * 60 * 1000;

export class PushOrchestrator {
  constructor(private readonly log: LogFn) {}

  async push(session: BridgeSession, items: PushItem[]): Promise<PushResult> {
    const requestId = crypto.randomBytes(8).toString("hex");
    const batches = partitionBatches(items);
    const totalBatches = batches.length;
    const totalItems = items.length;

    // Empty push: still announce request + complete so the plugin has a
    // well-formed end-of-stream (and we don't special-case the wire).
    if (totalBatches === 0) {
      return new Promise<PushResult>((resolve, reject) => {
        let settled = false;
        const timeout = setTimeout(() => {
          finish(() => reject(new Error("push timed out waiting for the Studio plugin")));
        }, PUSH_TIMEOUT_MS);

        const finish = (action: () => void): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeout);
          unsubscribe();
          action();
        };

        const unsubscribe = session.onMessage((message: FerMessage) => {
          if (isMessageOfType(message, "error")) {
            if (message.sessionToken !== undefined && message.sessionToken !== session.sessionToken) {
              return;
            }
            finish(() => reject(new Error(`${message.code}: ${message.message}`)));
          }
        });

        session.send({
          type: "push_request",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken: session.sessionToken,
          requestId,
          totalBatches: 0,
          totalItems: 0,
        });
        this.log(`→ push_request id=${requestId} totalBatches=0 totalItems=0`);
        session.send({
          type: "push_complete",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken: session.sessionToken,
          requestId,
        });
        this.log(`→ push_complete id=${requestId}`);
        // Plugin may not reply to empty complete; resolve locally.
        finish(() => resolve({ totalItems: 0, batchCount: 0, applied: [], errors: [] }));
      });
    }

    return new Promise<PushResult>((resolve, reject) => {
      let settled = false;
      let nextToSend = 0;
      let unackedCount = 0;
      const unacked = new Set<number>();
      const ackTimers = new Map<number, ReturnType<typeof setTimeout>>();
      const applied: string[] = [];
      const errors: PushApplyError[] = [];

      const overallTimeout = setTimeout(() => {
        finish(() => reject(new Error("push timed out waiting for the Studio plugin")));
      }, PUSH_TIMEOUT_MS);

      const finish = (action: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(overallTimeout);
        for (const t of ackTimers.values()) {
          clearTimeout(t);
        }
        ackTimers.clear();
        unsubscribe();
        action();
      };

      const armAckTimeout = (batchIndex: number): void => {
        const timer = setTimeout(() => {
          if (settled || !unacked.has(batchIndex)) {
            return;
          }
          finish(() =>
            reject(
              new Error(
                `push_batch_ack timeout for batchIndex ${batchIndex} after ${BATCH_ACK_TIMEOUT_MS}ms`,
              ),
            ),
          );
        }, BATCH_ACK_TIMEOUT_MS);
        ackTimers.set(batchIndex, timer);
      };

      const trySendMore = (): void => {
        if (settled) {
          return;
        }
        while (unackedCount < MAX_INFLIGHT_BATCHES && nextToSend < totalBatches) {
          const batch = batches[nextToSend];
          nextToSend += 1;
          unacked.add(batch.batchIndex);
          unackedCount += 1;
          session.send({
            type: "push_batch",
            protocolVersion: PROTOCOL_VERSION,
            sessionToken: session.sessionToken,
            requestId,
            batchIndex: batch.batchIndex,
            totalBatches,
            items: batch.items,
          });
          this.log(
            `→ push_batch ${batch.batchIndex + 1}/${totalBatches} (${batch.items.length} items)`,
          );
          armAckTimeout(batch.batchIndex);
        }

        if (nextToSend >= totalBatches && unackedCount === 0) {
          session.send({
            type: "push_complete",
            protocolVersion: PROTOCOL_VERSION,
            sessionToken: session.sessionToken,
            requestId,
          });
          this.log(`→ push_complete id=${requestId}`);
          finish(() =>
            resolve({
              totalItems,
              batchCount: totalBatches,
              applied,
              errors,
            }),
          );
        }
      };

      const unsubscribe = session.onMessage((message: FerMessage) => {
        if (isMessageOfType(message, "push_batch_ack")) {
          if (message.requestId !== requestId) {
            return;
          }
          if (!unacked.has(message.batchIndex)) {
            this.log(`stale/duplicate push_batch_ack for batch ${message.batchIndex}`);
            return;
          }
          unacked.delete(message.batchIndex);
          unackedCount -= 1;
          const timer = ackTimers.get(message.batchIndex);
          if (timer) {
            clearTimeout(timer);
            ackTimers.delete(message.batchIndex);
          }
          for (const p of message.applied) {
            applied.push(p);
          }
          for (const e of message.errors) {
            errors.push(e);
          }
          this.log(
            `← push_batch_ack ${message.batchIndex} applied=${message.applied.length} errors=${message.errors.length}`,
          );
          trySendMore();
          return;
        }

        if (isMessageOfType(message, "error")) {
          if (message.sessionToken !== undefined && message.sessionToken !== session.sessionToken) {
            return;
          }
          finish(() => reject(new Error(`${message.code}: ${message.message}`)));
        }
      });

      session.send({
        type: "push_request",
        protocolVersion: PROTOCOL_VERSION,
        sessionToken: session.sessionToken,
        requestId,
        totalBatches,
        totalItems,
      });
      this.log(`→ push_request id=${requestId} totalBatches=${totalBatches} totalItems=${totalItems}`);
      trySendMore();
    });
  }
}
