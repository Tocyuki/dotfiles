import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, readdir, unlink, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { root } from "./runtime.mjs";
import { slack } from "./services.mjs";

const exec = promisify(execFile);
const pi = join(homedir(), ".local/bin/pi");
const jobs = join(root, "jobs");
const agents = join(homedir(), "Library/LaunchAgents");
const domain = "gui/" + process.getuid();
const label = name => "local.pi.job." + name;
const file = name => join(jobs, name + ".json");
const plist = name => join(agents, label(name) + ".plist");
const validate = name => {
  if (!/^[a-z0-9][a-z0-9_-]{0,45}$/.test(name || "")) throw Error("Use a lowercase job name");
};
const xml = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const load = async name => JSON.parse(await readFile(file(name), "utf8"));
const launch = (...args) => exec("/bin/launchctl", args);

export async function schedule(args, cwd) {
  await mkdir(jobs, { recursive: true, mode: 0o700 });
  await mkdir(agents, { recursive: true });
  if (!args || args === "list") {
    const list = [];
    for (const f of (await readdir(jobs)).filter(f => f.endsWith(".json"))) {
      const job = await load(f.slice(0, -5));
      list.push([job.name, job.time, job.channel || "local", job.cwd].join(" "));
    }
    return list.join("\n") || "No jobs";
  }
  const [action, name] = args.split(/\s+/);
  validate(name);
  if (action === "remove") {
    await load(name);
    await launch("bootout", domain + "/" + label(name)).catch(error => {
      if (error.code !== 3 && error.code !== 113) throw error;
    });
    await unlink(plist(name));
    await unlink(file(name));
    return "Removed " + name;
  }
  if (action === "run") {
    await load(name);
    await launch("kickstart", domain + "/" + label(name));
    return "Started " + name;
  }
  if (action === "result") return readFile(join(jobs, name + ".txt"), "utf8");
  const match = args.match(/^add\s+\S+\s+([01]\d|2[0-3]):([0-5]\d)\s+(?:--slack\s+([CDG][A-Z0-9]+)\s+)?([\s\S]+)$/);
  if (!match || match[4].startsWith("--slack")) throw Error("add NAME HH:MM [--slack CHANNEL_ID] PROMPT");
  const [, hour, minute, channel, prompt] = match;
  const node = (await exec("/usr/bin/which", ["node"])).stdout.trim();
  const bin = dirname(node).replace(/\/Cellar\/node[^/]*\/[^/]+\/bin$/, "/bin");
  await stat(pi);
  const runner = join(root, "extensions/workspace/run.mjs");
  await stat(runner);
  const job = { name, cwd, time: hour + ":" + minute, channel, prompt };
  const argv = [join(bin, "node"), runner, name].map(a => "<string>" + xml(a) + "</string>").join("");
  const path = [bin, join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  const config = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label(name)}</string>
<key>ProgramArguments</key><array>${argv}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${+hour}</integer><key>Minute</key><integer>${+minute}</integer></dict>
<key>Umask</key><integer>63</integer>
</dict></plist>`;
  await writeFile(file(name), JSON.stringify(job), { flag: "wx", mode: 0o600 });
  let created = false;
  try {
    await writeFile(plist(name), config, { flag: "wx", mode: 0o600 });
    created = true;
    await launch("bootstrap", domain, plist(name));
  } catch (error) {
    if (created) await unlink(plist(name));
    await unlink(file(name));
    throw error;
  }
  return "Scheduled " + name + " daily " + job.time + " " + (channel || "local");
}

export async function run(name) {
  validate(name);
  const job = await load(name);
  const result = join(jobs, name + ".txt");
  const save = value => writeFile(result, value, { mode: 0o600 });
  try {
    const pending = exec(pi, [
      "--no-session", "--no-skills", "--no-context-files",
      "--no-mcp",
      "--no-extensions", "-e", join(root, "extensions/workspace/index.js"),
      "--model", "llama-local/Qwen3.8-Flash-Next-UD-IQ4_XS", "--tools", "workspace_read",
      "--mode", "json", "-p", job.prompt,
    ], { cwd: jobs, timeout: 900000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PI_SCHEDULED: "1" } });
    pending.child.stdin.end();
    const { stdout } = await pending;
    const last = stdout.trim().split("\n").map(line => JSON.parse(line))
      .findLast(e => e.type === "message_end" && e.message.role === "assistant")?.message;
    if (last?.stopReason !== "stop") throw Error("Pi did not finish");
    const text = last.content.filter(b => b.type === "text").map(b => b.text).join("");
    if (!text.trim()) throw Error("Pi returned no answer");
    await save(text);
    if (job.channel) {
      try {
        await slack("chat.postMessage", { channel: job.channel, text: text.slice(0, 3900), mrkdwn: "false",
          unfurl_links: "false", unfurl_media: "false" });
      } catch { await save("Slack delivery failed\n" + text); process.exitCode = 1; }
    }
  } catch {
    await save("Pi job failed at " + new Date().toISOString());
    process.exitCode = 1;
  }
  const status = process.exitCode ? " failed" : " completed";
  await exec("/usr/bin/osascript", ["-e", 'display notification "' + name + status + '" with title "Pi Agent"']);
}
