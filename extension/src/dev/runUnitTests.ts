/**
 * Offline unit tests for Phase 6 — pure logic that does not need Studio
 * or a VS Code host. Run after build:
 *
 *   npm run build && npm test
 *
 * Exits 0 on success, 1 on failure.
 */
import * as assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partitionBatches } from "../server/batchPartition";
import { MAX_BATCH_BYTES, MAX_BATCH_ITEMS, type PullItem, type PushItem } from "../protocol/messages";
import { resolveItemPath, PathOutsideRootError, toRelativePosix } from "../writer/paths";
import { hashSource, writeBaseline, readBaseline } from "../writer/baseline";
import { isScriptFilePath } from "../writer/scriptPaths";
import { Writer } from "../writer/Writer";
import { collectPushItems, updateBaselineAfterPush } from "../server/PushCollector";
import { formatUserError, hintForCode } from "../ui/errors";
import { ProjectRegistry, type RegistryStorage } from "../server/ProjectRegistry";
import { createHandshakeResolver } from "../server/handshakeResolver";
import { writeConfig as writeFerConfig, readConfig as readFerConfig } from "../ferConfig";
import { BridgeServer } from "../server/BridgeServer";
import { WebSocket } from "ws";
import { PROTOCOL_VERSION, PORT_FALLBACK_RANGE } from "../protocol/messages";

let failed = 0;
let passed = 0;

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      passed += 1;
      console.log(`  ok  ${name}`);
    })
    .catch((err: unknown) => {
      failed += 1;
      console.error(`  FAIL ${name}`);
      console.error(err);
    });
}

async function main(): Promise<void> {
  console.log("FER unit tests (offline)\n");

  await test("partitionBatches empty", () => {
    assert.deepEqual(partitionBatches([]), []);
  });

  await test("partitionBatches respects item cap", () => {
    const items = Array.from({ length: MAX_BATCH_ITEMS + 5 }, (_, i) => ({ n: i }));
    const batches = partitionBatches(items);
    assert.equal(batches.length, 2);
    assert.equal(batches[0].items.length, MAX_BATCH_ITEMS);
    assert.equal(batches[1].items.length, 5);
    assert.equal(batches[0].batchIndex, 0);
    assert.equal(batches[1].batchIndex, 1);
  });

  await test("partitionBatches single oversized item alone", () => {
    const huge = { blob: "x".repeat(MAX_BATCH_BYTES) };
    const batches = partitionBatches([huge, { small: true }]);
    assert.ok(batches.length >= 2);
    assert.equal(batches[0].items.length, 1);
  });

  await test("resolveItemPath accepts relative posix", () => {
    const root = path.resolve(os.tmpdir(), "fer-project-path-test");
    const abs = resolveItemPath(root, "ServerScriptService/Main.server.lua");
    assert.equal(path.normalize(abs).startsWith(path.normalize(root)), true);
    assert.equal(toRelativePosix(root, abs), "ServerScriptService/Main.server.lua");
  });

  await test("resolveItemPath rejects .. escape", () => {
    const root = path.resolve(os.tmpdir(), "fer-project-path-test");
    assert.throws(() => resolveItemPath(root, "../outside.lua"), PathOutsideRootError);
  });

  await test("isScriptFilePath suffixes", () => {
    assert.equal(isScriptFilePath("a.server.lua"), true);
    assert.equal(isScriptFilePath("a.client.lua"), true);
    assert.equal(isScriptFilePath("a.lua"), true);
    assert.equal(isScriptFilePath("a.meta.json"), false);
    assert.equal(isScriptFilePath("ServerScriptService"), false);
  });

  await test("hashSource stable", () => {
    assert.equal(hashSource("hello\n"), hashSource("hello\n"));
    assert.notEqual(hashSource("a"), hashSource("b"));
  });

  await test("formatUserError maps codes", () => {
    const msg = formatUserError("PROJECT_NAME_MISMATCH: expected my-game");
    assert.match(msg, /project name/i);
    assert.match(msg, /PROJECT_NAME_MISMATCH/);
    assert.match(hintForCode("PERMISSION_MISSING_HTTP"), /HTTP Requests/);
  });

  await test("Writer + baseline + collector round-trip", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-unit-"));
    try {
      const log = (): void => {
        /* quiet */
      };
      const writer = new Writer(tmp, log);
      await writer.beginPull();

      const items: PullItem[] = [
        {
          path: "ServerScriptService",
          kind: "folder",
          className: "ServerScriptService",
          originalName: "ServerScriptService",
        },
        {
          path: "ServerScriptService/Main.server.lua",
          kind: "script",
          className: "Script",
          source: "print(1)\n",
          originalName: "Main",
        },
        {
          path: "ReplicatedStorage/Mod.lua",
          kind: "script",
          className: "ModuleScript",
          source: "return {}\n",
          originalName: "Mod",
        },
      ];
      await writer.writeBatch(items);
      const finish = await writer.finishPull(items.length);
      assert.equal(finish.filesWritten, 3); // 2 scripts + no init.meta for ServerScriptService? SSS is not Folder class — containerNeedsMeta true → init.meta.json
      // ServerScriptService is className ServerScriptService, not Folder → needs init.meta.json
      // scripts: Main + Mod = 2 scripts; dirs may add meta
      assert.ok(finish.filesWritten >= 2);

      const baseline = await readBaseline(tmp);
      assert.ok(baseline);
      assert.ok(baseline.scripts["ServerScriptService/Main.server.lua"]);
      assert.ok(baseline.scripts["ReplicatedStorage/Mod.lua"]);

      // No changes → empty push set
      let collected = await collectPushItems(tmp, log);
      assert.equal(collected.items.length, 0);

      // Edit Main
      await fs.writeFile(path.join(tmp, "ServerScriptService", "Main.server.lua"), "print(2)\n", "utf8");
      collected = await collectPushItems(tmp, log);
      assert.equal(collected.items.length, 1);
      assert.equal(collected.items[0].path, "ServerScriptService/Main.server.lua");
      assert.equal(collected.items[0].source, "print(2)\n");

      // After push baseline update, clean again
      await updateBaselineAfterPush(tmp, ["ServerScriptService/Main.server.lua"], log);
      collected = await collectPushItems(tmp, log);
      assert.equal(collected.items.length, 0);

      // Second pull with fewer items prunes stale
      const writer2 = new Writer(tmp, log);
      await writer2.beginPull();
      await writer2.writeBatch([
        {
          path: "ServerScriptService",
          kind: "folder",
          className: "ServerScriptService",
          originalName: "ServerScriptService",
        },
        {
          path: "ServerScriptService/Main.server.lua",
          kind: "script",
          className: "Script",
          source: "print(2)\n",
          originalName: "Main",
        },
      ]);
      const finish2 = await writer2.finishPull(2);
      assert.ok(finish2.staleFilesRemoved >= 1);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("writeBaseline / readBaseline round-trip", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-base-"));
    try {
      await writeBaseline(tmp, {
        lastSyncAt: "2026-07-20T00:00:00.000Z",
        scripts: { "a.lua": hashSource("x"), "b.lua": hashSource("y") },
      });
      const b = await readBaseline(tmp);
      assert.equal(b?.scripts["a.lua"], hashSource("x"));
      assert.equal(b?.scripts["b.lua"], hashSource("y"));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("PushItem partition smoke", () => {
    const items: PushItem[] = Array.from({ length: 3 }, (_, i) => ({
      path: `s${i}.lua`,
      source: `print(${i})`,
    }));
    const batches = partitionBatches(items);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].items.length, 3);
  });

  await test("ProjectRegistry register/lookup/unregister", () => {
    const store = new Map<string, unknown>();
    const storage: RegistryStorage = {
      get: (key) => store.get(key) as never,
      update: async (key, value) => {
        store.set(key, value);
      },
    };
    const reg = new ProjectRegistry(storage);
    assert.equal(reg.list().length, 0);

    reg.register({ projectName: "alpha", workspacePath: "/tmp/a" });
    reg.register({ projectName: "beta", workspacePath: "/tmp/b" });
    assert.equal(reg.list().length, 2);
    assert.deepEqual(reg.lookup("alpha"), { projectName: "alpha", workspacePath: "/tmp/a" });

    // Re-register: dedupes by name (newest wins).
    reg.register({ projectName: "alpha", workspacePath: "/tmp/a2" });
    assert.equal(reg.list().length, 2);
    assert.equal(reg.lookup("alpha")?.workspacePath, "/tmp/a2");

    // has / unregister.
    assert.equal(reg.has("alpha"), true);
    assert.equal(reg.has("nope"), false);
    assert.equal(reg.unregister("alpha"), true);
    assert.equal(reg.unregister("alpha"), false);
    assert.equal(reg.list().length, 1);

    // Reload survives — entries persisted via storage.
    const reg2 = new ProjectRegistry(storage);
    assert.equal(reg2.list().length, 1);
    assert.equal(reg2.list()[0].projectName, "beta");
  });

  await test("handshakeResolver fast-path when workspace config matches", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-resolver-"));
    try {
      await writeFerConfig(tmp, { projectName: "alpha", protocolVersion: 1 });
      const reg = new ProjectRegistry({
        get: () => undefined,
        update: async () => {
          /* no-op */
        },
      });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      const res = await resolver({ projectName: "alpha" });
      assert.equal(res.kind, "fast-path");
      if (res.kind === "fast-path") {
        assert.equal(res.name, "alpha");
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("handshakeResolver conflict when workspace config differs", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-resolver-"));
    try {
      await writeFerConfig(tmp, { projectName: "alpha", protocolVersion: 1 });
      const reg = new ProjectRegistry({
        get: () => undefined,
        update: async () => {
          /* no-op */
        },
      });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      const res = await resolver({ projectName: "beta" });
      assert.equal(res.kind, "conflict");
      if (res.kind === "conflict") {
        assert.equal(res.name, "alpha");
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("handshakeResolver pending when name unknown", async () => {
    const reg = new ProjectRegistry({
      get: () => undefined,
      update: async () => {
        /* no-op */
      },
    });
    reg.register({ projectName: "alpha", workspacePath: "/tmp/a" });
    const log = (): void => {
      /* quiet */
    };
    const resolver = createHandshakeResolver({
      registry: reg,
      log,
      getWorkspaceRoot: () => undefined,
    });
    const res = await resolver({ projectName: "unknown-name" });
    assert.equal(res.kind, "pending");
    if (res.kind === "pending") {
      // knownNames lists registered projects only (not the claimed name).
      assert.equal(res.knownNames.includes("unknown-name"), false);
      assert.ok(res.knownNames.includes("alpha"));
    }
  });

  await test("handshakeResolver register-auto writes config when registry matches open root", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-resolver-auto-"));
    try {
      const store = new Map<string, unknown>();
      const reg = new ProjectRegistry({
        get: (key) => store.get(key) as never,
        update: async (key, value) => {
          store.set(key, value);
        },
      });
      reg.register({ projectName: "auto-game", workspacePath: tmp });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      const res = await resolver({ projectName: "auto-game" });
      assert.equal(res.kind, "register-auto");
      if (res.kind === "register-auto") {
        assert.equal(res.name, "auto-game");
        assert.equal(res.workspacePath, tmp);
      }
      const written = await readFerConfig(tmp);
      assert.ok(written);
      assert.equal(written?.projectName, "auto-game");
      assert.equal(written?.protocolVersion, 1);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("handshakeResolver pending when registry points at different path", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-resolver-other-"));
    try {
      const reg = new ProjectRegistry({
        get: () => undefined,
        update: async () => {
          /* no-op */
        },
      });
      reg.register({ projectName: "elsewhere", workspacePath: path.join(tmp, "other") });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      // Open folder has no config; registry knows the name but at another path.
      const res = await resolver({ projectName: "elsewhere" });
      assert.equal(res.kind, "pending");
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("handshakeResolver placeId match wins over name (ADR-0016)", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-place-"));
    try {
      await writeFerConfig(tmp, { projectName: "disk-name", protocolVersion: 1, placeId: 99 });
      const reg = new ProjectRegistry({
        get: () => undefined,
        update: async () => {
          /* no-op */
        },
      });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      // Plugin claims a different display name but same placeId → fast-path.
      const res = await resolver({
        projectName: "plugin-name",
        placeId: 99,
        placeName: "My Place",
      });
      assert.equal(res.kind, "fast-path");
      if (res.kind === "fast-path") {
        assert.equal(res.name, "disk-name");
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("handshakeResolver register-auto by placeId stamps config", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fer-place-auto-"));
    try {
      const store = new Map<string, unknown>();
      const reg = new ProjectRegistry({
        get: (key) => store.get(key) as never,
        update: async (key, value) => {
          store.set(key, value);
        },
      });
      reg.register({ projectName: "old-label", workspacePath: tmp, placeId: 4242 });
      const log = (): void => {
        /* quiet */
      };
      const resolver = createHandshakeResolver({
        registry: reg,
        log,
        getWorkspaceRoot: () => tmp,
      });
      const res = await resolver({
        projectName: "fresh-label",
        placeId: 4242,
        intent: "create",
      });
      assert.equal(res.kind, "register-auto");
      const written = await readFerConfig(tmp);
      assert.equal(written?.projectName, "fresh-label");
      assert.equal(written?.placeId, 4242);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  await test("ProjectRegistry lookupByPlaceId", () => {
    const store = new Map<string, unknown>();
    const reg = new ProjectRegistry({
      get: (key) => store.get(key) as never,
      update: async (key, value) => {
        store.set(key, value);
      },
    });
    reg.register({ projectName: "a", workspacePath: "/a", placeId: 1 });
    reg.register({ projectName: "b", workspacePath: "/b", placeId: 2 });
    assert.equal(reg.lookupByPlaceId(2)?.projectName, "b");
    // Re-register same placeId replaces prior entry.
    reg.register({ projectName: "b2", workspacePath: "/b2", placeId: 2 });
    assert.equal(reg.lookupByPlaceId(2)?.workspacePath, "/b2");
    assert.equal(reg.lookup("b"), undefined);
  });

  await test("BridgeServer pending resolve keeps messageHandlers (ADR-0015)", async () => {
    const logs: string[] = [];
    const log = (line: string): void => {
      logs.push(line);
    };

    const server = new BridgeServer(async (claim) => {
      assert.equal(typeof claim.projectName, "string");
      return {
        kind: "pending",
        knownNames: ["known-a"],
        placeId: claim.placeId,
        intent: claim.intent,
      };
    }, log);

    const port = await server.start();
    assert.ok(PORT_FALLBACK_RANGE.includes(port as (typeof PORT_FALLBACK_RANGE)[number]));

    const pendingEvents: string[] = [];
    server.onProjectPending((ev) => {
      pendingEvents.push(ev.requestedName);
    });

    const ws = await connectClient(port);
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          protocolVersion: PROTOCOL_VERSION,
          projectName: "pending-game",
          pluginVersion: "0.0.0-test",
          placeId: 777,
          placeName: "Test Place",
          intent: "create",
        }),
      );

      // Wait until the server parks the hello.
      await waitFor(() => server.hasPending && pendingEvents.includes("pending-game"), 2000);
      assert.equal(server.hasPending, true);
      assert.equal(server.pendingProjectName, "pending-game");
      assert.equal(server.session === undefined, true);

      // Resolve — must promote with the same handler set the socket uses.
      server.resolvePending("pending-game");

      const ack = await waitForMessage(ws, "hello_ack", 2000);
      assert.equal(ack.type, "hello_ack");
      assert.equal(ack.projectName, "pending-game");
      assert.equal(typeof ack.sessionToken, "string");
      assert.equal(server.hasPending, false);

      // Snapshot the getter once; control-flow narrowing on getters is flaky.
      const sessionAfter = server.session;
      assert.equal(sessionAfter !== undefined, true);
      if (sessionAfter === undefined) {
        throw new Error("expected active session after resolvePending");
      }
      assert.equal(sessionAfter.projectName, "pending-game");

      // Register a post-handshake handler via the session API and prove the
      // socket still delivers into that set (the original bug emptied it).
      const received: string[] = [];
      sessionAfter.onMessage((msg: { type: string }) => {
        received.push(msg.type);
      });

      ws.send(
        JSON.stringify({
          type: "status_request",
          protocolVersion: PROTOCOL_VERSION,
          sessionToken: ack.sessionToken,
        }),
      );
      await waitFor(() => received.includes("status_request"), 2000);
      assert.deepEqual(received, ["status_request"]);
    } finally {
      ws.close();
      server.stop();
    }
  });

  await test("BridgeServer conflict rejects with PROJECT_NAME_MISMATCH", async () => {
    const server = new BridgeServer(async () => ({ kind: "conflict", name: "on-disk" }), () => {
      /* quiet */
    });
    const port = await server.start();
    const ws = await connectClient(port);
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          protocolVersion: PROTOCOL_VERSION,
          projectName: "from-plugin",
          pluginVersion: "0.0.0-test",
        }),
      );
      const err = await waitForMessage(ws, "error", 2000);
      assert.equal(err.code, "PROJECT_NAME_MISMATCH");
    } finally {
      ws.close();
      server.stop();
    }
  });

  await test("BridgeServer rejectPending closes parked socket", async () => {
    const server = new BridgeServer(async () => ({ kind: "pending", knownNames: [] }), () => {
      /* quiet */
    });
    const port = await server.start();
    const ws = await connectClient(port);
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          protocolVersion: PROTOCOL_VERSION,
          projectName: "nope",
          pluginVersion: "0.0.0-test",
        }),
      );
      await waitFor(() => server.hasPending, 2000);
      const errPromise = waitForMessage(ws, "error", 2000);
      server.rejectPending("dismissed by user", "nope");
      const err = await errPromise;
      assert.equal(err.code, "INTERNAL_ERROR");
      assert.match(String(err.message), /dismissed by user/);
      assert.equal(server.hasPending, false);
    } finally {
      ws.close();
      server.stop();
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

function connectClient(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(() => reject(new Error("connect timeout")), 3000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForMessage(
  ws: WebSocket,
  type: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${type}`));
    }, timeoutMs);
    const onMessage = (raw: { toString(): string }) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (parsed.type === type) {
        cleanup();
        resolve(parsed);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onMessage);
    };
    ws.on("message", onMessage);
  });
}

function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error("waitFor timeout"));
        return;
      }
      setTimeout(tick, 20);
    };
    tick();
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
