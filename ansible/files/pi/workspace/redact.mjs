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
