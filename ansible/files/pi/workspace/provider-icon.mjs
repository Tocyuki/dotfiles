// local-cli IDs start with the transport, even when it serves another vendor's model.
const icons = new Map([
  ["anthropic", ""], ["claude", ""], ["claude-code", ""],
  ["openai", ""], ["openai-codex", ""], ["codex", ""],
  ["google", "✦"], ["google-ai-ultra", "✦"], ["google-gemini-cli", "✦"], ["google-antigravity", "✦"],
  ["google-vertex", ""], ["gemini", "✦"], ["agy", "✦"],
  ["devin", "\uf6f0"], ["qwen", "\uf6f1"], ["llama-local", ""], ["ollama", ""],
  ["github-copilot", ""], ["amazon-bedrock", ""], ["azure-openai-responses", ""],
]);

export function providerIcon(model) {
  const provider = model?.provider === "local-cli" ? model.id?.split("-", 1)[0] : model?.provider;
  if (["llama-local", "ollama"].includes(provider) && /^qwen/i.test(model.id)) return icons.get("qwen");
  return icons.get(provider) ?? "";
}
