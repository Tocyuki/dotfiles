import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

// The temporary CLIs never contact providers. Their replies echo the selected ID.
test("Pi forwards Codex effort and routes Devin and Antigravity variants", t => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-model-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PI_CODING_AGENT_DIR: cwd, PATH: cwd + ":" + process.env.PATH };
  const script = (name, body) => writeFileSync(join(cwd, name), "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  script("claude", "exit 1");
  script("codex", `
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r request
case "$request" in
  *model/list*)
    echo '{"id":2,"result":{"data":[{"model":"test","displayName":"Test","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}]}]}}'
    exit 0 ;;
esac
echo '{"id":2,"result":{"thread":{"id":"one"}}}'
read -r turn
printf '%s\\n' "$turn" | grep -q '"effort":"low"' || exit 1
echo '{"method":"item/started","params":{"item":{"id":"msg","type":"agentMessage"}}}'
echo '{"method":"item/completed","params":{"item":{"id":"msg","text":"low"}}}'
echo '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}'
`);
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
  script("agy", `
if [ "$1" = models ]; then
  printf 'gemini-test\\tGemini Test\\nclaude-test\\tClaude Test\\n'
  exit 0
fi
test "$1" = acp
read -r init
echo '{"id":1,"result":{}}'
read -r session
echo '{"id":2,"result":{"sessionId":"one","models":{"currentModelId":"other"}}}'
read -r selection
case "$selection" in
  *gemini-test*) selected=gemini-test ;;
  *claude-test*) selected=claude-test ;;
  *) exit 1 ;;
esac
echo '{"id":3,"result":{}}'
read -r prompt
printf '{"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"text":"%s"}}}}\\n' "$selected"
echo '{"id":4,"result":{"stopReason":"end_turn"}}'
`);
  const run = (id, ...flags) => execFileSync("pi", [
    "--no-extensions", "-e", resolve("ansible/files/pi/pi-cli.js"), "--no-session",
    "--no-skills", "--no-context-files", "--tools", "read",
    ...flags, "--model", "local-cli/" + id, "-p", "test",
  ], { env, cwd, encoding: "utf8", timeout: 30000 }).trim();
  assert.equal(run("codex-test", "--thinking", "low"), "low");
  for (const [id, expected] of [
    ["devin-swe-low", "swe-low"], ["devin-swe-thinkmode", "swe-thinking"],
    ["gemini-test", "gemini-test"], ["agy-claude-test", "claude-test"],
  ]) assert.equal(run(id), expected);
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
  fake("codex", "gpt-6.3-astra", `
read -r init
echo '{"id":1,"result":{}}'
read -r initialized
read -r request
echo '{"id":2,"result":{"thread":{"id":"one"},"model":"gpt-6.3-astra"}}'
read -r turn
echo '{"method":"item/started","params":{"item":{"id":"msg","type":"agentMessage"}}}'
echo '{"method":"item/completed","params":{"item":{"id":"msg","text":"recovered"}}}'
echo '{"method":"turn/completed","params":{"turn":{"status":"completed"}}}'
`);
  writeFileSync(join(cwd, "settings.json"), JSON.stringify({retry:{enabled:false}}));
  const run = id => execFileSync("pi", [
    "--no-extensions", "-e", resolve("ansible/files/pi/pi-cli.js"), "--no-session",
    "--no-skills", "--no-context-files", "--tools", "read",
    "--thinking", "high", "--model", "local-cli/" + id, "-p", "code review",
  ], { env, cwd, encoding: "utf8", timeout: 15000, stdio: "pipe" }).trim();
  assert.equal(run("adaptive"), "recovered");
  assert.throws(() => run("claude-fable-5-2"));
  assert.equal(readFileSync(join(cwd, "calls"), "utf8"), "claude-code\ncodex\nclaude-code\n");
  fake("claude-code", "claude-fable-5-2", `
cat >/dev/null
echo '{"type":"result","result":"I cannot access the Pi tools."}'
`);
  assert.equal(run("adaptive"), "recovered");
  assert.throws(() => run("claude-fable-5-2"));
});
