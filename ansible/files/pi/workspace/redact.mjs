// Protect model-bound text only. Keep credentials for transport and local tool execution separate.
const hidden = "[redacted]";
const sensitiveField = /password|passwd|passphrase|secret|authorization|api[_-]?key|token|cookie|private[_ -]?key|access[_-]?key|session[_-]?id|database[_-]?url|connection[_-]?string|x-amz-(?:signature|credential)|^sig(?:nature)?$/i;
const sensitiveLine = /password|passwd|passphrase|secret|authorization|api[_-]?key|token|private[_ -]?key|access[_-]?key/i;
const credential = /\b(?:Bearer|Basic)\s+[\w.+/=-]{8,}|(?:gh[pousr]_|github_pat_|sk-|xox[baprs]-)[\w./-]{8,}|\b(?:ASIA|AKIA)[A-Z0-9]{16}\b|\beyJ[\w-]+\.[\w-]+\.[\w-]+|\bAIza[\w-]{30,}/i;
const assignment = /(?:password|passwd|passphrase|secret|authorization|api[_-]?key|token|private[_ -]?key|access[_-]?key|cookie|session[_-]?id|database[_-]?url|connection[_-]?string|x-amz-(?:signature|credential))["']?\s*[:=]|[?&](?:sig(?:nature)?|key|auth|code|sid)=|--(?:password|token|api-key|cookie)\s+/i;
const userInfo = /(?:[a-z][a-z\d+.-]{0,31}:)?\/\/[^/\s?#@]+@/i;
const privateKey = /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi;

function sensitive(line, strict) {
  // Check encoded URLs and JSON-escaped header values without changing ordinary output.
  const decoded = line.replace(/\\(["'/])/g, "$1").replace(/%([\da-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return (strict && sensitiveLine.test(decoded)) || assignment.test(decoded) ||
    credential.test(decoded) || userInfo.test(line) || userInfo.test(decoded);
}

function environmentSecrets() {
  return Object.entries(process.env).filter(([key, value]) => value.length >= 10 && sensitiveField.test(key))
    .map(([, value]) => value).sort((a, b) => b.length - a.length);
}

export function redact(value, { omit = false, strict = true, secrets = environmentSecrets() } = {}) {
  let text = String(value ?? "").replace(privateKey, hidden);
  // A command may echo just a credential, without its field name.
  for (const secret of secrets) if (text.includes(secret)) text = text.replaceAll(secret, hidden);
  const lines = [];
  let continuation = false;
  for (const line of text.split(/\r\n?|\n/)) {
    const mask = continuation || sensitive(line, strict);
    continuation = mask && /(?:[:=]|\\)\s*$/.test(line);
    if (!mask) lines.push(line);
    else if (!omit) lines.push(hidden);
  }
  return lines.join("\n");
}

// Apply again at serialization, including nested fields in objects and arrays.
export function modelJSON(data, { strict = true } = {}) {
  const secrets = environmentSecrets();
  return JSON.stringify(data, (key, value) => {
    if (sensitiveField.test(key)) return hidden;
    return typeof value === "string" ? redact(value, { strict, secrets }) : value;
  });
}

// Provider envelopes also contain protocol fields such as max_tokens, signatures,
// binary attachments and JSON schemas. Only treat actual text and tool data as input.
const textFields = new Set(["text", "content", "system", "systemInstruction", "system_instruction",
  "instructions", "input", "output", "prompt", "description", "reasoning_content", "summary", "result",
  "parts", "messages", "contents", "response", "json", "thinking", "reasoning"]);
const dataFields = new Set(["arguments", "args", "response", "json", "metadata"]);
const opaque = new Set(["signature", "thoughtSignature", "thought_signature", "encrypted_content",
  "encryptedContent", "inlineData", "inline_data", "input_schema", "parameters", "parametersJsonSchema",
  "response_format", "responseSchema", "inputSchema", "json_schema"]);

export function maskProviderPayload(payload) {
  const secrets = environmentSecrets();
  const clean = value => redact(value, { strict: false, secrets });
  function visit(value, field = "", data = false) {
    if (typeof value === "string") {
      if (field === "arguments" && !data) {
        // OpenAI encodes function arguments as a JSON string, even inside JSON.
        try { return JSON.stringify(visit(JSON.parse(value), "", true)); }
        catch { return "{}"; }
      }
      if (field === "url" && value.startsWith("data:")) return value;
      if (field === "url") return clean(value);
      return data || textFields.has(field) ? clean(value) : value;
    }
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
    if (Array.isArray(value)) return value.map(item => visit(item, field, data));
    // SDK options may include live AbortSignal, streams or other non-JSON handles.
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    if (!data && (value.type === "thinking" && value.signature || value.type === "redacted_thinking")) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (data && sensitiveField.test(key)) return [key, hidden];
      if (!data && opaque.has(key)) return [key, child];
      const toolInput = key === "input" && !Array.isArray(child) && typeof child === "object";
      const nested = data || toolInput || (dataFields.has(key) && typeof child === "object");
      return [key, visit(child, key, nested)];
    }));
  }
  return visit(payload);
}

export function registerProviderMask(pi) {
  pi.on("before_provider_request", ({ payload }, ctx) => {
    if (ctx.model?.provider === "local-cli" && Array.isArray(payload?.history)) return;
    // Pi continues with the original payload if an extension handler throws.
    try { return maskProviderPayload(payload); }
    catch { return {}; }
  });
}
