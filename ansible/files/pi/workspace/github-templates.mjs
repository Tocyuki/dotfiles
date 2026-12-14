import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const queries = {
  issue: `issueTemplates { filename title body }
    forms: object(expression: "HEAD:.github/ISSUE_TEMPLATE") { ... on Tree { entries { name } } }`,
  pr: "pullRequestTemplates { filename body }",
};

export async function githubTemplates(repo, kind, signal) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo || "") || /\/\.+$/.test(repo)) throw Error("Expected owner/repo");
  if (!Object.hasOwn(queries, kind)) throw Error("Expected issue or pr");
  const [owner, name] = repo.split("/");
  const query = `query($owner:String!, $name:String!) {
    repository(owner:$owner, name:$name) { ${queries[kind]} }
  }`;
  const { stdout } = await exec("gh", ["api", "--hostname", "github.com", "graphql",
    "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name],
  { signal, timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  const { data, errors } = JSON.parse(stdout);
  const repository = data?.repository;
  const templates = kind === "issue" ? repository?.issueTemplates : repository?.pullRequestTemplates;
  if (errors?.length || !Array.isArray(templates)) throw Error("Unable to verify GitHub templates");
  const forms = (repository.forms?.entries ?? []).map(e => e.name)
    .filter(name => /\.ya?ml$/i.test(name) && !/^config\.ya?ml$/i.test(name));
  return { templates, forms };
}

function sections(body) {
  const lines = [];
  let fence;
  for (const raw of body.replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/)) {
    const line = raw.trim().replace(/\s+/g, " ");
    if (fence) {
      if (line.startsWith(fence) && !line.replaceAll(fence[0], "")) fence = undefined;
      continue;
    }
    fence = line.match(/^(?:`{3,}|~{3,})/)?.[0];
    if (!fence && line) lines.push(line.replace(/^[-*+] \[[xX ]\] /, "- [ ] "));
  }
  return lines;
}

export function checkTemplate({ template, text = "" }, { templates, forms }) {
  if (!templates.length && !forms.length && !template) return;
  const selected = template ? templates.find(t => t.filename === template)
    : templates.length === 1 && !forms.length ? templates[0] : undefined;
  if (!selected) {
    if (!templates.length || forms.includes(template)) throw Error("Use GitHub's Issue Form in the browser");
    throw Error("Choose a template filename using github_templates: " + [...templates.map(t => t.filename), ...forms].join(", "));
  }
  const source = selected.body ?? "";
  const visible = value => value.replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/\s+/g, " ").trim();
  if (!visible(text) || visible(text) === visible(source)) throw Error("Fill in the GitHub template before creating");
  const lines = sections(source);
  const structure = lines.filter(line => /^(?:#{1,6} |[-*+] \[[ xX]\] )/.test(line));
  const actual = sections(text);
  let cursor = 0;
  for (const required of structure.length ? structure : lines) {
    while (cursor < actual.length && actual[cursor] !== required && !actual[cursor].startsWith(required + " ")) cursor++;
    if (cursor === actual.length) throw Error("Missing or out-of-order template line: " + required);
    cursor++;
  }
  return selected.filename;
}
