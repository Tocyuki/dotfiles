// Compare only explicit references, keeping leading zeros and separate ID namespaces.
// Ordinary counts, timestamps, decimals and numeric prefixes of compound IDs are not IDs.
const normalize = s => s.normalize("NFKC").replace(/[*`]/g, "");
const reference = /(?<![a-z0-9_])(id|pr|issue)\s*(?:は|[:=])?\s*#?\s*(\d+)(?![a-z0-9_-]|[.,]\d)/gi;
function references(text, kind) {
  return new Set(Array.from(text.matchAll(reference))
    .filter(m => m[1].toLowerCase() === kind).map(m => m[2]));
}

export function completedBatch(result) {
  if (result?.name !== "task" || result.isError) return;
  try {
    const rows = JSON.parse(typeof result.content === "string" ? result.content : result.content.join(""));
    if (Array.isArray(rows) && rows.length && rows.length <= 4 &&
        rows.every(r => r?.state === "done" && typeof r.output === "string" && typeof r.name === "string")) return rows;
  } catch { /* Plain text or truncated tool results cannot establish a conflict. */ }
}

export function taskConflict(rows, answer) {
  if (!rows) return;
  const reply = normalize(answer);
  const children = rows.map(r => ({ name: normalize(r.name).trim().toLowerCase(), text: normalize(r.output) }));
  const labels = children.map(c => c.name);
  const sections = reply.split(/[;。\n]|\.\s+/);
  for (const kind of ["id", "pr", "issue"]) {
    const claims = references(reply, kind);
    if (!claims.size) continue;
    const ids = children.map(c => references(c.text, kind));
    // Only compare a complete set if each child reported one unambiguous value.
    const expected = new Set(ids.flatMap(set => [...set]));
    if (ids.every(set => set.size === 1) && claims.size === expected.size &&
        [...claims].some(id => !expected.has(id))) return "reference_mismatch";

    // A swap preserves the set, so check explicitly attributed rows separately.
    for (const section of sections) {
      const line = section.trim().replace(/^[-•|]\s*/, "");
      const owners = labels.filter(label => label && line.toLowerCase().startsWith(label) &&
        /^\s*(?:[:|]|の(?:レコード)?ID)/i.test(line.slice(label.length)));
      if (owners.length !== 1) continue;
      const source = ids[labels.indexOf(owners[0])];
      const values = references(line, kind);
      if (source.size === 1 && values.size === 1 && !source.has([...values][0])) return "assignment_mismatch";
    }
  }
}
