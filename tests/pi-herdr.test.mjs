import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { createBoard, splitPane } from "../ansible/files/pi/workspace/herdr.mjs";

test("split targets the caller and runs the viewer only in the returned pane", async () => {
  const calls = [];
  await splitPane("/tmp/test/view.sock", async (cmd, args) => {
    assert.equal(cmd, "herdr");
    calls.push(args);
    return { stdout: args[1] === "split" ? '{"result":{"pane":{"pane_id":"w9:p7"}}}' : "" };
  });
  assert.deepEqual(calls[0], ["pane", "split", "--current", "--direction", "right", "--no-focus"]);
  assert.deepEqual(calls[1].slice(0, 3), ["pane", "run", "w9:p7"]);
  assert.match(calls[1][3], /herdr-view\.mjs/);
  await assert.rejects(splitPane("unused", async () => ({ stdout: '{"result":{}}' })), /pane ID/);
});

test("one private monitor steers and stops only live children and closes with Pi", { timeout: 4000 }, async t => {
  const calls = [], paths = [];
  const board = createBoard(assert.fail, async path => { paths.push(path); });
  t.after(() => board.close());
  const start = id => board.start({
    id, role: "task", model: "demo",
    control: (op, text) => calls.push([id, op, text]),
  });
  const finish = start("Alpha");
  start("Beta");
  await board.open();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(paths.length, 1);
  assert.equal(statSync(dirname(paths[0])).mode & 0o777, 0o700);
  const client = createConnection(paths[0]);
  t.after(() => client.destroy());
  const lines = createInterface({ input: client })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  assert.deepEqual((await read()).agents.map(a => a.id), ["Alpha", "Beta"]);
  client.write("send 1 private input\n");
  assert.doesNotMatch(JSON.stringify(await read()), /private input/);
  client.write("stop 2\n");
  await read();
  finish("done");
  assert.equal((await read()).agents[0].state, "done");
  client.write("stop 1\n");
  await read();
  assert.deepEqual(calls, [["Alpha", "send", "private input"], ["Beta", "stop", undefined]]);
  const closed = once(client, "close");
  board.close();
  await closed;
  assert.equal(existsSync(dirname(paths[0])), false);
});
