/**
 * Drives one `fer pull` over an established bridge session: sends
 * `pull_request`, writes each `pull_batch` durably via Writer *before*
 * acking (ADR-0010 — the ack is the plugin's durability signal and its
 * cue to send more, up to the 3-in-flight cap), and resolves on
 * `pull_complete`. Batches are processed strictly in the order the
 * messages arrive (an internal queue), so a slow disk write can't cause
 * batch N+1's ack to race ahead of batch N's.
 */
import * as crypto from "node:crypto";
import { PROTOCOL_VERSION, isMessageOfType, type FerMessage } from "../protocol/messages";
import type { BridgeSession } from "./BridgeServer";
import type { Writer } from "../writer/Writer";

export type LogFn = (line: string) => void;

export interface PullResult {
  itemCount: number;
  batchCount: number;
  filesWritten: number;
  staleFilesRemoved: number;
}

/** Generous ceiling so a stalled/crashed plugin doesn't hang a pull forever. */
const PULL_TIMEOUT_MS = 5 * 60 * 1000;

export class PullOrchestrator {
  constructor(
    private readonly writer: Writer,
    private readonly log: LogFn,
  ) {}

  async pull(session: BridgeSession, root: string): Promise<PullResult> {
    const requestId = crypto.randomBytes(8).toString("hex");
    await this.writer.beginPull();

    return new Promise<PullResult>((resolve, reject) => {
      let settled = false;
      let batchCount = 0;
      let chain: Promise<void> = Promise.resolve();

      const timeout = setTimeout(() => {
        finish(() => reject(new Error("pull timed out waiting for the Studio plugin")));
      }, PULL_TIMEOUT_MS);

      const finish = (action: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        unsubscribe();
        action();
      };

      // Serializes batch handling so writes/acks happen in arrival order,
      // even though writeBatch is async and multiple batches may be
      // in flight per ADR-0010's 3-unacked window.
      const enqueue = (task: () => Promise<void>): void => {
        chain = chain.then(task).catch((err: unknown) => {
          finish(() => reject(err instanceof Error ? err : new Error(String(err))));
        });
      };

      const unsubscribe = session.onMessage((message: FerMessage) => {
        if (isMessageOfType(message, "pull_batch")) {
          if (message.requestId !== requestId) {
            return;
          }
          enqueue(async () => {
            if (settled) {
              return;
            }
            await this.writer.writeBatch(message.items);
            batchCount += 1;
            this.log(`wrote pull_batch ${message.batchIndex + 1}/${message.totalBatches} (${message.items.length} items)`);
            session.send({
              type: "pull_batch_ack",
              protocolVersion: PROTOCOL_VERSION,
              sessionToken: session.sessionToken,
              requestId,
              batchIndex: message.batchIndex,
            });
          });
          return;
        }

        if (isMessageOfType(message, "pull_complete")) {
          if (message.requestId !== requestId) {
            return;
          }
          enqueue(async () => {
            if (settled) {
              return;
            }
            const { filesWritten, staleFilesRemoved } = await this.writer.finishPull(message.itemCount);
            finish(() =>
              resolve({ itemCount: message.itemCount, batchCount, filesWritten, staleFilesRemoved }),
            );
          });
          return;
        }

        if (isMessageOfType(message, "error")) {
          if (message.sessionToken !== undefined && message.sessionToken !== session.sessionToken) {
            return;
          }
          finish(() => reject(new Error(`${message.code}: ${message.message}`)));
          return;
        }

        // Anything else (e.g. a stray push_batch_ack) isn't ours to handle here.
      });

      session.send({
        type: "pull_request",
        protocolVersion: PROTOCOL_VERSION,
        sessionToken: session.sessionToken,
        requestId,
        root,
      });
      this.log(`→ pull_request id=${requestId} root=${root}`);
    });
  }
}
