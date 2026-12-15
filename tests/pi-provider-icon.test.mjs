import assert from "node:assert/strict";
import test from "node:test";
import { providerIcon } from "../ansible/files/pi/workspace/provider-icon.mjs";

test("CLI icons follow the selected connection even for cross-provider models", () => {
  const cli = id => providerIcon({ provider: "local-cli", id });
  const icons = ["claude-code", "codex", "gemini-4-carbon-low", "devin-swe-2-1-low"].map(cli);
  assert.equal(new Set([...icons, providerIcon({ provider: "llama-local" })]).size, 5);
  assert.equal(cli("devin-claude-opus-4-6"), icons[3]);
  assert.equal(providerIcon({ provider: "google-ai-ultra" }), icons[2]);
  assert.equal(cli("codex-gpt-6"), icons[1]);
  assert.equal(cli("claude-opus-4-6"), icons[0]);
  assert.equal(providerIcon({ provider: "anthropic" }), icons[0]);
  assert.equal(providerIcon({ provider: "openai-codex" }), icons[1]);
  assert.equal(providerIcon({ provider: "unknown" }), providerIcon(undefined));
});

test("Devin and local Qwen use their own logo glyphs", () => {
  assert.equal(providerIcon({ provider: "local-cli", id: "devin-qwen-3" }), "\uf6f0");
  assert.equal(providerIcon({ provider: "llama-local", id: "Qwen3.8-Flash-Next-UD-IQ4_XS" }), "\uf6f1");
  assert.equal(providerIcon({ provider: "ollama", id: "qwen3:8b" }), "\uf6f1");
  assert.notEqual(providerIcon({ provider: "llama-local", id: "other" }), "\uf6f1");
});
