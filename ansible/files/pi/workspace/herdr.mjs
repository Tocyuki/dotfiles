import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const viewer = fileURLToPath(new URL("./herdr-view.mjs", import.meta.url));

export async function splitPane(socket, run = execute) {
  const pane = async (...args) => {
    const { stdout } = await run("herdr", ["pane", ...args], { timeout: 5000 });
    if (args[0] === "run" && !stdout.trim()) return;
    const response = JSON.parse(stdout);
    if (!response.result) throw Error("Herdr pane command failed");
    return response.result;
  };
  const result = await pane("split", "--current", "--direction", "right", "--no-focus");
  const id = result.pane?.pane_id;
  if (!id || id === process.env.HERDR_PANE_ID) throw Error("Missing new pane ID");
  await pane("run", id, "exec node " + quote(viewer) + " " + quote(socket));
}

// Keep callbacks local. Only display metadata goes to the companion terminal.
export function createBoard(notify, launch = splitPane) {
  const rows = new Map();
  let serial = 0, server, dir, client, opening, timer, closed = false;
  let autoOpen = process.env.PI_HERDR_AUTO !== "0";
  const publish = notice => {
    if (!client?.destroyed && client?.writable) {
      const agents = Array.from(rows.values(), ({ control, ...row }) => row);
      client.write(JSON.stringify({ agents, notice }) + "\n");
    }
  };
  const command = async line => {
    const match = /^(stop|send) (\d+)(?: (.+))?$/.exec(line.trim());
    const row = match && rows.get(Number(match[2]));
    if (!row?.control || (match[1] === "stop" ? match[3] : !match[3])) {
      return publish("実行中の番号と操作を確認してください");
    }
    try {
      await row.control(match[1], match[3]);
      publish("#" + row.number + (match[1] === "stop" ? " 中断を要求しました" : " 指示を渡しました"));
    } catch {
      publish("操作できませんでした。親の Pi で状態を確認してください");
    }
  };
  const connect = socket => {
    if (closed || client) return socket.destroy();
    clearTimeout(timer);
    opening = false;
    client = socket;
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", data => {
      buffer += data;
      if (buffer.length > 8192) return socket.destroy();
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) void command(line);
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { client = undefined; });
    publish();
  };
  async function open() {
    if (closed || opening || client) return;
    autoOpen = false;
    opening = true;
    try {
      if (!server) {
        dir = mkdtempSync("/tmp/pi-herdr-");
        server = createServer(connect);
        server.listen(dir + "/view.sock");
        await once(server, "listening");
        server.unref();
      }
      if (closed) return;
      await launch(dir + "/view.sock");
      if (closed || client) return;
      timer = setTimeout(() => {
        opening = false;
        if (!client) notify("Herdr の接続を確認できません。/herdr-agents で再試行できます");
      }, 12000);
      timer.unref();
    } catch {
      opening = false;
      if (!server?.listening && dir) {
        rmSync(dir, { recursive: true, force: true });
        server = undefined;
      }
      if (!closed) notify("Herdr ペインを開けません。Pi の処理は継続します");
    } finally {
      if (client) opening = false;
    }
  }
  return {
    open,
    start({ id, role, model, control }) {
      const number = ++serial;
      const row = { number, id, role, model, control, state: "running", started: Date.now() };
      rows.set(number, row);
      for (const [key, item] of rows) {
        if (rows.size <= 24) break;
        if (!item.control) rows.delete(key);
      }
      publish();
      if (autoOpen) void open();
      return (state, tool, model) => {
        if (!row.control || closed) return;
        Object.assign(row, { state, tool, model: model ?? row.model });
        if (state !== "running") {
          row.ended = Date.now();
          delete row.control;
        }
        publish();
      };
    },
    close() {
      closed = true;
      clearTimeout(timer);
      client?.destroy();
      server?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
      rows.clear();
    },
  };
}

export default function herdr(pi) {
  let board;
  pi.registerCommand("herdr-agents", {
    description: "Open the Pi subagent monitor in Herdr",
    handler: async (_, ctx) => {
      if (!board) return ctx.ui.notify("Herdr 内で pi を起動してください", "info");
      await board.open();
    },
  });
  pi.on("session_start", (_, ctx) => {
    if (ctx.mode === "tui" && process.env.HERDR_ENV === "1" && process.env.HERDR_PANE_ID) {
      board?.close();
      board = createBoard(text => ctx.ui.notify(text, "warning"));
    }
  });
  pi.on("session_shutdown", () => { board?.close(); board = undefined; });
  return () => board;
}
