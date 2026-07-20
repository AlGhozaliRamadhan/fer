#!/usr/bin/env node
/**
 * Mock Studio plugin for Phase 6 offline e2e against the real extension
 * bridge (extension is the WebSocket *server*; this is the *client*).
 *
 * Prerequisites:
 *   cd extension && npm install && npm run build
 *   # Start Extension Development Host with a FER project open, or any
 *   # process that runs BridgeServer on 34873–34877.
 *
 * Usage (from extension/ so `ws` resolves):
 *   node dev/mock-plugin.mjs --project my-game
 *   node dev/mock-plugin.mjs --project my-game --fixtures ../test-fixtures/synthetic-pull-items.json
 *
 * Flow:
 *   1. Probe ports, send hello
 *   2. On pull_request → stream synthetic pull_batch(es) + pull_complete
 *   3. On push_request / push_batch → push_batch_ack (apply to in-memory store)
 *
 * Node ≥ 20. Depends on `ws` from this package.
 */
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const require = createRequire(import.meta.url);
const { WebSocket } = require("ws");

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const PROJECT = flag("project", "my-game");
const FIXTURES = resolve(
  flag("fixtures", resolve(__dirname, "../../test-fixtures/synthetic-pull-items.json")),
);
const PORTS = [34873, 34874, 34875, 34876, 34877];
const PROTOCOL_VERSION = 1;
const MAX_BATCH_ITEMS = 200;
const PLUGIN_VERSION = "0.0.0-mock";

const pullItems = JSON.parse(readFileSync(FIXTURES, "utf8"));
/** @type {Map<string, string>} path → source for scripts we "applied" */
const appliedSources = new Map();
for (const it of pullItems) {
  if (it.kind === "script" && typeof it.source === "string") {
    appliedSources.set(it.path, it.source);
  }
}

function partition(items) {
  const batches = [];
  let current = [];
  const flush = () => {
    if (current.length === 0) return;
    batches.push(current);
    current = [];
  };
  for (const item of items) {
    current.push(item);
    if (current.length >= MAX_BATCH_ITEMS) flush();
  }
  flush();
  return batches;
}

function send(ws, obj) {
  const raw = JSON.stringify(obj);
  console.log("→", obj.type, obj.requestId || obj.code || "");
  ws.send(raw);
}

/**
 * @param {number} port
 * @returns {Promise<import('ws').WebSocket>}
 */
function connectPort(port) {
  return new Promise((resolveP, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* ignore */
      }
      reject(new Error(`timeout opening ${port}`));
    }, 1500);
    ws.once("open", () => {
      clearTimeout(timer);
      resolveP(ws);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  console.log(`mock-plugin project=${PROJECT} fixtures=${FIXTURES} (${pullItems.length} items)`);

  let ws = null;
  let sessionToken = null;

  for (const port of PORTS) {
    try {
      console.log(`probing ${port}…`);
      ws = await connectPort(port);
      console.log(`open on ${port}`);
      break;
    } catch (err) {
      console.log(`  skip ${port}: ${err.message || err}`);
    }
  }
  if (!ws) {
    console.error("could not connect to any FER bridge port 34873–34877");
    console.error("Start the VS Code extension (F5) with a matching .fer/config.json first.");
    process.exit(1);
  }

  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      console.log("bad json", data.toString().slice(0, 100));
      return;
    }
    console.log("←", msg.type, msg.requestId || msg.code || "");

    if (msg.type === "hello_ack") {
      sessionToken = msg.sessionToken;
      console.log("session ok", sessionToken?.slice(0, 12) + "…");
      return;
    }

    if (msg.type === "error") {
      console.error("error", msg.code, msg.message);
      if (!sessionToken) process.exit(1);
      return;
    }

    if (!sessionToken) return;
    if (msg.sessionToken && msg.sessionToken !== sessionToken) {
      send(ws, {
        type: "error",
        protocolVersion: PROTOCOL_VERSION,
        sessionToken,
        code: "AUTH_INVALID_TOKEN",
        message: "token mismatch",
      });
      return;
    }

    if (msg.type === "pull_request") {
      const requestId = msg.requestId;
      const batches = partition(pullItems);
      const totalBatches = batches.length;
      console.log(`pull → ${pullItems.length} items, ${totalBatches} batch(es)`);
      if (totalBatches === 0) {
        send(ws, {
          type: "pull_complete",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken,
          requestId,
          itemCount: 0,
        });
        return;
      }
      // Send all batches; real plugin waits for acks — we still honor acks
      // but send sequentially after each ack for simplicity.
      let next = 0;
      const pending = new Map();
      const trySend = () => {
        while (next < totalBatches && pending.size < 3) {
          const batchIndex = next;
          const items = batches[next];
          next += 1;
          pending.set(batchIndex, true);
          send(ws, {
            type: "pull_batch",
            protocolVersion: PROTOCOL_VERSION,
            sessionToken,
            requestId,
            batchIndex,
            totalBatches,
            items,
          });
        }
        if (next >= totalBatches && pending.size === 0) {
          send(ws, {
            type: "pull_complete",
            protocolVersion: PROTOCOL_VERSION,
            sessionToken,
            requestId,
            itemCount: pullItems.length,
          });
        }
      };
      ws._pullState = { requestId, pending, trySend, next: () => next, totalBatches };
      // monkey: handle acks via shared handler below
      trySend();
      return;
    }

    if (msg.type === "pull_batch_ack") {
      const st = ws._pullState;
      if (!st || msg.requestId !== st.requestId) return;
      st.pending.delete(msg.batchIndex);
      st.trySend();
      return;
    }

    if (msg.type === "push_request") {
      ws._push = {
        requestId: msg.requestId,
        totalBatches: msg.totalBatches,
        totalItems: msg.totalItems,
      };
      console.log(
        `push_request batches=${msg.totalBatches} items=${msg.totalItems}`,
      );
      if (msg.totalBatches === 0) {
        console.log("empty push — waiting for push_complete");
      }
      return;
    }

    if (msg.type === "push_batch") {
      const applied = [];
      const errors = [];
      for (const item of msg.items || []) {
        if (!item || typeof item.path !== "string") {
          errors.push({
            path: "?",
            code: "PUSH_APPLY_FAILED",
            message: "bad item",
          });
          continue;
        }
        if (!appliedSources.has(item.path) && !item.path.endsWith(".lua")) {
          errors.push({
            path: item.path,
            code: "PUSH_APPLY_FAILED",
            message: "unknown path in mock",
          });
          continue;
        }
        appliedSources.set(item.path, item.source ?? "");
        applied.push(item.path);
        console.log(`  applied ${item.path} (${(item.source || "").length} bytes)`);
      }
      send(ws, {
        type: "push_batch_ack",
        protocolVersion: PROTOCOL_VERSION,
        sessionToken,
        requestId: msg.requestId,
        batchIndex: msg.batchIndex,
        applied,
        errors,
      });
      return;
    }

    if (msg.type === "push_complete") {
      console.log("push_complete — in-memory script store size", appliedSources.size);
      return;
    }
  });

  ws.on("close", () => {
    console.log("socket closed");
    process.exit(0);
  });

  send(ws, {
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    projectName: PROJECT,
    pluginVersion: PLUGIN_VERSION,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
