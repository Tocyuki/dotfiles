import { createConnection } from "node:net";
import { createInterface } from "node:readline";

const socket = createConnection(process.argv[2]);
const terminal = createInterface({ input: process.stdin, output: process.stdout, prompt: "› " });
const safe = s => String(s ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 64);
const colors = { running: 36, done: 32, stopped: 33, error: 31 };
let agents = [], notice = "";
function draw() {
  const width = Math.max(16, (process.stdout.columns || 72) - 2);
  const lines = ["\x1b[1;36mPi  /  Agents\x1b[0m   " + agents.filter(a => !a.ended).length + " running", ""];
  const sorted = agents.slice().sort((a, b) => Number(!!a.ended) - Number(!!b.ended) || b.number - a.number);
  const limit = Math.max(1, Math.floor(((process.stdout.rows || 24) - 8) / 2));
  for (const a of sorted.slice(0, limit)) {
    const elapsed = Math.floor(((a.ended || Date.now()) - a.started) / 1000);
    const label = ("#" + a.number + " " + safe(a.id) + " · " + safe(a.role)).slice(0, Math.max(8, width - 17));
    lines.push("\x1b[" + colors[a.state] + "m" + a.state.padEnd(8) + "\x1b[0m " + label + "  " + elapsed + "s",
      ("  " + safe(a.model) + (a.tool ? "  › " + safe(a.tool) : "")).slice(0, width));
  }
  if (!agents.length) lines.push("Waiting for Pi tasks…");
  if (sorted.length > limit) lines.push("+" + (sorted.length - limit) + " more");
  lines.push("", "send N <message>  ·  stop N  ·  q", safe(notice));
  process.stdout.write("\x1b[H\x1b[2J" + lines.join("\n") + "\n");
  terminal.prompt(true);
}
const timer = setInterval(draw, 1000);
createInterface({ input: socket }).on("line", line => {
  const data = JSON.parse(line);
  agents = data.agents;
  notice = data.notice || "";
  draw();
});
terminal.on("line", line => {
  if (line.trim() === "q") terminal.close();
  else socket.write(line + "\n");
});
terminal.on("close", () => socket.destroy());
socket.on("error", () => { process.exitCode = 1; });
socket.on("close", () => { clearInterval(timer); terminal.close(); });
