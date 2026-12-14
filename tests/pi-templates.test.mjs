import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { confirmedWrite } from "../ansible/files/pi/workspace/writes.mjs";

const load = filename => ({
  filename: filename.split("/").pop(),
  body: readFileSync(new URL("../.github/" + filename, import.meta.url), "utf8").replace(/^---\n[\s\S]*?\n---\n/, ""),
});
const bug = load("ISSUE_TEMPLATE/bug_report.md");
const feature = load("ISSUE_TEMPLATE/feature_request.md");
const pr = load("pull_request_template.md");
const args = { repo: "example/test", title: "test", head: "feature", base: "main" };

test("reject bad templates before confirmation or any write", async () => {
  const never = () => assert.fail("No confirmation or write expected");
  const run = (fields, source = async () => ({ templates: [bug, feature], forms: [] })) =>
    confirmedWrite({ ...args, action: "github_create_issue", ...fields }, undefined,
      { hasUI: true, ui: { confirm: never } }, never, source);
  await assert.rejects(run({ text: "freeform" }), /Choose/);
  await assert.rejects(run({ template: bug.filename, text: bug.body }), /Fill in/);
  await assert.rejects(run({ template: bug.filename, text: feature.body }), /Missing/);
  await assert.rejects(run({ template: bug.filename, text: bug.body.replace("## 再現手順", "") }), /Missing/);
  await assert.rejects(run({ template: bug.filename, text: bug.body.replace("- [ ] Homebrew", "") }), /Missing/);
  await assert.rejects(run({}, async () => { throw Error("offline"); }), /offline/);
  await assert.rejects(run({}, async () => ({ templates: [], forms: ["bug.yml"] })), /Issue Form/);
});

for (const [kind, selected, templates] of [["issue", bug, [bug, feature]], ["pr", pr, [pr]]]) {
  test("preserve " + kind + " template in preview and payload", async () => {
    const text = selected.body.replace("- [ ]", "- [x]").replace(/<!--.*?-->/, "テスト内容");
    const fields = { ...args, action: "github_create_" + kind, text };
    if (kind === "issue") fields.template = selected.filename;
    const ctx = { hasUI: true, ui: { confirm: async (_, preview) => {
      assert.equal(JSON.parse(preview).template, selected.filename);
      return true;
    } } };
    const result = await confirmedWrite(fields, undefined, ctx, async plan => {
      assert.equal(plan.body.body, text);
      return { number: 1 };
    }, async (repo, requested) => {
      assert.equal(repo, args.repo);
      assert.equal(requested, kind);
      return { templates, forms: [] };
    }, async () => ({ required: false }));
    assert.equal(result.number, 1);
  });
}
