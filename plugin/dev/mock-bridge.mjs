#!/usr/bin/env node
/**
 * Minimal FER bridge mock for Phase 2 plugin verification (no VS Code extension).
 *
 * Usage:
 *   node plugin/dev/mock-bridge.mjs [--project my-game] [--port 34873] [--root game]
 *
 * Flow:
 *   1. Listen on 127.0.0.1:port
 *   2. On hello → hello_ack (if projectName matches)
 *   3. After handshake, send pull_request
 *   4. Ack every pull_batch; print summary on pull_complete
 *
 * Node 20+. No npm dependencies (manual WebSocket handshake).
 */

import http from "node:http";
import crypto from "node:crypto";
import { randomBytes } from "node:crypto";

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(`--${name}`);
  if (i >= 0 && args[i + 1]) return args[i + 1];
  return fallback;
}

const PORT = Number(flag("port", "34873"));
const PROJECT = flag("project", "my-game");
const ROOT = flag("root", "game");
const AUTO_PULL = !args.includes("--no-auto-pull");
const PROTOCOL_VERSION = 1;

function acceptKey(secWebSocketKey) {
  return crypto
    .createHash("sha1")
    .update(secWebSocketKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
}

/** @param {import('node:net').Socket} socket */
function sendFrame(socket, payload) {
  const data = Buffer.from(payload, "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // text, FIN
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, data]));
}

/** @param {Buffer} buf */
function parseFrames(buf) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const b0 = buf[offset];
    const b1 = buf[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let hdr = 2;
    if (len === 126) {
      if (offset + 4 > buf.length) break;
      len = buf.readUInt16BE(offset + 2);
      hdr = 4;
    } else if (len === 127) {
      if (offset + 10 > buf.length) break;
      const big = buf.readBigUInt64BE(offset + 2);
      len = Number(big);
      hdr = 10;
    }
    const maskLen = masked ? 4 : 0;
    const total = hdr + maskLen + len;
    if (offset + total > buf.length) break;
    let payload = buf.subarray(offset + hdr + maskLen, offset + total);
    if (masked) {
      const mask = buf.subarray(offset + hdr, offset + hdr + 4);
      const out = Buffer.alloc(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ mask[i % 4];
      payload = out;
    }
    if (opcode === 0x8) {
      messages.push({ type: "close" });
    } else if (opcode === 0x1 || opcode === 0x2) {
      messages.push({ type: "message", data: payload.toString("utf8") });
    }
    offset += total;
  }
  return { messages, rest: buf.subarray(offset) };
}

function sendJson(socket, obj) {
  const raw = JSON.stringify(obj);
  console.log("→", raw.slice(0, 200) + (raw.length > 200 ? "…" : ""));
  sendFrame(socket, raw);
}

const server = http.createServer((req, res) => {
  res.writeHead(426, { "Content-Type": "text/plain" });
  res.end("FER mock bridge — WebSocket only\n");
});

server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }
  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    "\r\n",
  ].join("\r\n");
  socket.write(headers);
  console.log("client upgraded");

  let buffer = Buffer.alloc(0);
  let sessionToken = null;
  let pullStarted = false;

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const { messages, rest } = parseFrames(buffer);
    buffer = rest;
    for (const m of messages) {
      if (m.type === "close") {
        console.log("client closed");
        socket.end();
        return;
      }
      if (m.type !== "message") continue;
      let msg;
      try {
        msg = JSON.parse(m.data);
      } catch {
        console.log("bad json", m.data);
        continue;
      }
      console.log("←", msg.type, msg.code || "", msg.requestId || "");

      if (msg.type === "hello") {
        if (msg.protocolVersion !== PROTOCOL_VERSION) {
          sendJson(socket, {
            type: "error",
            protocolVersion: PROTOCOL_VERSION,
            code: "PROTOCOL_VERSION_UNSUPPORTED",
            message: "unsupported protocol version",
            details: { expected: PROTOCOL_VERSION, received: msg.protocolVersion },
          });
          socket.end();
          return;
        }
        if (msg.projectName !== PROJECT) {
          sendJson(socket, {
            type: "error",
            protocolVersion: PROTOCOL_VERSION,
            code: "PROJECT_NAME_MISMATCH",
            message: `expected projectName ${PROJECT}`,
            details: { expected: PROJECT, received: msg.projectName },
          });
          socket.end();
          return;
        }
        sessionToken = randomBytes(32).toString("hex");
        sendJson(socket, {
          type: "hello_ack",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken,
          projectName: PROJECT,
        });
        // Kick off a pull shortly after handshake (disable with --no-auto-pull)
        if (AUTO_PULL) {
          setTimeout(() => {
            if (pullStarted) return;
            pullStarted = true;
            const requestId = `mock-${Date.now()}`;
            sendJson(socket, {
              type: "pull_request",
              protocolVersion: PROTOCOL_VERSION,
              sessionToken,
              requestId,
              root: ROOT,
            });
          }, 200);
        } else {
          console.log("auto-pull disabled — waiting for plugin traffic only");
        }
        continue;
      }

      if (msg.type === "push_request") {
        console.log(
          `push_request id=${msg.requestId} batches=${msg.totalBatches} items=${msg.totalItems}`,
        );
        continue;
      }

      if (msg.type === "push_batch") {
        const applied = [];
        const errors = [];
        for (const it of msg.items || []) {
          if (it && typeof it.path === "string") {
            applied.push(it.path);
            console.log(`  mock-apply ${it.path}`);
          }
        }
        sendJson(socket, {
          type: "push_batch_ack",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken,
          requestId: msg.requestId,
          batchIndex: msg.batchIndex,
          applied,
          errors,
        });
        continue;
      }

      if (msg.type === "push_complete") {
        console.log("push_complete", msg.requestId);
        continue;
      }

      if (msg.type === "pull_batch") {
        console.log(
          `   batch ${msg.batchIndex + 1}/${msg.totalBatches} items=${msg.items?.length ?? 0}`
        );
        if (Array.isArray(msg.items)) {
          for (const it of msg.items.slice(0, 5)) {
            console.log(`     - ${it.kind} ${it.path}`);
          }
          if (msg.items.length > 5) console.log(`     … +${msg.items.length - 5} more`);
        }
        sendJson(socket, {
          type: "pull_batch_ack",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken,
          requestId: msg.requestId,
          batchIndex: msg.batchIndex,
        });
        continue;
      }

      if (msg.type === "pull_complete") {
        console.log(`pull_complete itemCount=${msg.itemCount}`);
        continue;
      }

      if (msg.type === "error") {
        console.log("plugin error:", msg.code, msg.message);
      }
    }
  });

  socket.on("error", (err) => console.error("socket error", err.message));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`FER mock bridge on ws://127.0.0.1:${PORT}`);
  console.log(`projectName=${PROJECT} root=${ROOT}`);
  console.log("waiting for plugin hello…");
});
