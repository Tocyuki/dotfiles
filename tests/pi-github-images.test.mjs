import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { confirmedWrite } from "../ansible/files/pi/workspace/writes.mjs";

test("GitHub media uses gh --attach after approval for both target kinds", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-gh-images-"));
  const path = process.env.PATH;
  t.after(async () => {
    process.env.PATH = path;
    await rm(cwd, { recursive: true, force: true });
  });
  process.env.PATH = cwd + ":" + path;
  await writeFile(join(cwd, "gh"), `#!/bin/sh
set -eu
if [ "$1" = api ]; then
  case "$4" in
    */2) echo '{"pull_request":{},"body":"![old](https://example.org/old.png)"}' ;;
    *) echo '{"body":""}' ;;
  esac
  exit 0
fi
printf '%s\\n' "$@" > args
cat > input
echo "https://github.com/example/test/issues/1"
if [ -f fail ]; then exit 1; fi
`, { mode: 0o700 });
  for (const file of ["a.png", "b c.png"]) await writeFile(join(cwd, file), Buffer.from("89504e470d0a1a0a", "hex"));
  const args = { repo: "example/test", title: "test", text: "## Images\n![new](./a.png)", attachments: ["./a.png", "b c.png"] };
  const submit = (fields, approve = true) => confirmedWrite({ ...args, ...fields }, undefined,
    { cwd, hasUI: true, ui: { confirm: async (_, preview) => {
      assert.equal(JSON.parse(preview).attachments?.[0], join(cwd, "a.png"));
      return approve;
    } } }, undefined, async () => ({ templates: [{ filename: "test.md", body: "## Images" }], forms: [] }), async () => ({ required: false }));
  const create = { action: "github_create_issue" };
  for (const text of ["## Images\n![a](other.png)", "## Images\n<img src='x'>", "## Images\nhttps://github.com/user-attachments/assets/123"]) {
    await assert.rejects(submit({ ...create, text }), /Use attachments/);
  }
  await assert.rejects(submit({ ...create, attachments: [] }), /Use attachments/);
  await assert.rejects(submit({ ...create, text: "No template" }), /Missing/);
  await assert.rejects(submit({ ...create, attachments: ["gh"] }), /Expected a local/);
  assert.equal((await submit(create, false)).status, "not_executed");
  await assert.rejects(readFile(join(cwd, "args")), { code: "ENOENT" });
  for (const [kind, id] of [["issue", "1"], ["pr", "2"]]) {
    for (const [verb, fields] of [
      ["create", { action: "github_create_" + kind, head: "feature", base: "main" }],
      ["edit", { action: "github_update_issue", id, text: kind === "pr" ? "![old](https://example.org/old.png)\n" + args.text : args.text }],
      ["comment", { action: "github_comment", id }],
    ]) {
      const response = await submit(fields);
      assert.equal(response.number, 1);
      const argv = (await readFile(join(cwd, "args"), "utf8")).trim().split("\n");
      assert.deepEqual(argv.slice(0, 2), [kind, verb]);
      assert.deepEqual(argv.slice(-6), ["--body-file", "-", "--attach", join(cwd, "a.png"), "--attach", join(cwd, "b c.png")]);
      assert.equal(await readFile(join(cwd, "input"), "utf8"), fields.text ?? args.text);
    }
  }
  await submit({ action: "github_update_issue", id: "2", text: undefined, title: undefined });
  assert.doesNotMatch(await readFile(join(cwd, "args"), "utf8"), /--body/);
  await writeFile(join(cwd, "fail"), "");
  await assert.rejects(submit(create), /partial uploads.*github.com\/example\/test\/issues\/1/);
});
