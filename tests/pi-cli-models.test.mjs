import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// The temporary CLIs never contact providers. Their replies echo the selected ID.
test("CLI extension registers only Claude and Devin, independently of adaptive", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-model-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: cwd + ":" + process.env.PATH };
  const script = (name, body) => writeFileSync(join(cwd, name), "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  script("claude", "exit 1");
  script("devin", `
if [ "$1" = models ]; then
  echo '{"families":[{"family_uid":"swe","variants":[{"model_uid":"swe-thinking","label":"SWE Thinking"},{"model_uid":"swe","label":"SWE"},{"model_uid":"swe-low","label":"SWE Low"},{"model_uid":"swe-medium","label":"SWE Medium"}]}]}'
  exit 0
fi
test "$4" = --model
read -r init
echo '{"id":1,"result":{}}'
read -r session
model=$5
if [ "$model" = swe-low ]; then model=swe-medium; fi
printf '{"id":2,"result":{"sessionId":"one","configOptions":[{"id":"model","currentValue":"%s"},{"id":"thought_level","currentValue":"low"}]}}\\n' "$model"
read -r prompt
printf '{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"%s"}}}}\\n' "$5"
echo '{"id":3,"result":{"stopReason":"end_turn"}}'
`);
  const list = (...extensions) => execFileSync("pi", [
    "--no-extensions", ...extensions.flatMap(name => ["-e", resolve("ansible/files/pi/" + name + ".js")]),
    "--list-models", "local-cli",
  ], { env, cwd, encoding:"utf8", timeout:15000 });
  const fixed = list("pi-cli");
  assert.match(fixed, /local-cli\s+claude-code/);
  assert.match(fixed, /local-cli\s+devin-swe-low/);
  assert.doesNotMatch(fixed, /local-cli\s+(?:adaptive|codex|gemini|agy|qwen)/);
  const adaptive = list("pi-adaptive");
  assert.match(adaptive, /local-cli\s+adaptive/);
  assert.doesNotMatch(adaptive, /local-cli\s+(?:claude|devin)/);
  assert.match(list("pi-adaptive", "pi-cli", "pi-status"), /local-cli\s+adaptive/);
  const run = (id, ...flags) => execFileSync("pi", [
    "--no-extensions", "-e", resolve("ansible/files/pi/pi-cli.js"), "--no-session",
    "--no-skills", "--no-context-files", "--tools", "read",
    ...flags, "--model", "local-cli/" + id, "-p", "test",
  ], { env, cwd, encoding: "utf8", timeout: 30000 }).trim();
  assert.equal(run("devin-swe-low"), "swe-low");
  assert.equal(run("devin-swe-thinkmode"), "swe-thinking");
});

test("Pi switches from rate-limited Claude to Codex only for adaptive requests", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-fallback-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: cwd + ":" + process.env.PATH, PI_OFFLINE: "1" };
  const fake = (name, model, body) => {
    writeFileSync(join(cwd, name + "-models.json"), JSON.stringify({
      saved: Date.now(), models: [{ model, label: model, efforts: ["low", "high"] }],
    }));
    writeFileSync(join(cwd, name === "claude-code" ? "claude" : name),
      "#!/bin/sh\nset -eu\necho " + name + " >> " + JSON.stringify(join(cwd, "calls")) + "\n" + body, { mode: 0o700 });
  };
  fake("claude-code", "claude-fable-5-2", `
cat >/dev/null
echo '{"type":"result","is_error":true,"result":"429 rate limit"}'
`);
  writeFileSync(join(cwd, "mock.js"), `
import { appendFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
export default pi => pi.registerProvider("openai-codex", {
  baseUrl:"http://localhost", api:"mock", apiKey:"test",
  models:[{id:"gpt-6.3-astra",name:"mock",reasoning:true,input:["text"],contextWindow:128000,maxTokens:4096,
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}],
  streamSimple(model, context, options) {
    appendFileSync("calls", options.apiKey === "test" ? "codex\\n" : "wrong credentials\\n");
    const stream = createAssistantMessageEventStream();
    const message = {role:"assistant", api:model.api, provider:model.provider, model:model.id,
      content:[{type:"text",text:"recovered"}],stopReason:"stop",timestamp:Date.now(),
      usage:{input:0,output:0,totalTokens:0,cacheRead:0,cacheWrite:0,cost:{...model.cost,total:0}}};
    stream.push({type:"start", partial:message});
    stream.push({type:"done", reason:"stop", message});
    return stream;
  },
});
`);
  writeFileSync(join(cwd, "settings.json"), JSON.stringify({retry:{enabled:false}}));
  const run = id => execFileSync("pi", [
    "--no-extensions", "-e", resolve("ansible/files/pi/pi-cli.js"),
    "-e", resolve("ansible/files/pi/pi-adaptive.js"), "-e", "./mock.js",
    "--no-session", "--no-skills", "--no-context-files", "--tools", "read",
    "--thinking", "high", "--model", "local-cli/" + id, "-p", "code review",
  ], { env, cwd, encoding: "utf8", timeout: 15000, stdio: "pipe" }).trim();
  assert.equal(run("adaptive"), "recovered");
  assert.throws(() => run("claude-fable-5-2"), /429 rate limit/);
  assert.equal(readFileSync(join(cwd, "calls"), "utf8"), "claude-code\ncodex\nclaude-code\n");
});

test("adaptive dispatch binds the live registry without retaining a session_start ctx", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-session-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: cwd + ":" + process.env.PATH, PI_OFFLINE: "1" };
  writeFileSync(join(cwd, "claude"), `#!/bin/sh
set -eu
cat >/dev/null
echo '{"type":"result","result":"current session"}'
`, { mode: 0o700 });
  // Invalidate the event context immediately after the handler returns, so the
  // race with a reload is reproducible without relying on terminal timing.
  writeFileSync(join(cwd, "reload.js"), `
import adaptive from ${JSON.stringify(resolve("ansible/files/pi/pi-adaptive.js"))};
export default function (pi) {
  adaptive({
    ...pi,
    on(name, handler) {
      if (name !== "session_start") return pi.on(name, handler);
      return pi.on(name, async (event, ctx) => {
        const { proxy, revoke } = Proxy.revocable(ctx, {});
        try { await handler(event, proxy); } finally { revoke(); }
      });
    },
  });
}
`);
  const result = execFileSync("pi", [
    "--no-extensions", "-e", "./reload.js", "-e", resolve("ansible/files/pi/pi-cli.js"),
    "--no-session", "--no-skills", "--no-context-files", "--model", "local-cli/adaptive",
    "--thinking", "medium", "-p", "hello",
  ], { env, cwd, encoding: "utf8", timeout: 15000, stdio: "pipe" });
  assert.equal(result.trim(), "current session");
});
