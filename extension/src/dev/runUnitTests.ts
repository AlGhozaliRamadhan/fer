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

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
