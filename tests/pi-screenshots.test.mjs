import { jevEnabled } from "../ansible/files/pi/workspace/jev-ui.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { appendFile, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { existsSync } from "node:fs";
import { captureScreen, clearScreens, needsScreenshot, requireScreen, screenLocked, touchesUI } from "../ansible/files/pi/workspace/pr-screenshots.mjs";
import { confirmedWrite } from "../ansible/files/pi/workspace/writes.mjs";

const cwd = process.cwd();
const args = { action: "github_create_pr", repo: "example/test", head: "feature", base: "main", title: "UI" };
const changed = async () => ({ required: true });
const templates = async () => ({ templates: [], forms: [] });

test("detect UI by changed paths, removed paths and rendering code", () => {
  for (const filename of ["index.html", "a.css", "app/page.tsx", "Views/Profile.swift", "components/a.js"]) {
    assert.ok(touchesUI({ filename }));
  }
  assert.ok(touchesUI({ filename: "a.ts", previous_filename: "a.tsx" }));
  assert.ok(touchesUI({ filename: "a.js", patch: "+ctx.ui.setStatus('model', text)" }));
  for (const filename of ["docs/index.html", "x.test.tsx", "server/api.ts"]) assert.ok(!touchesUI({ filename }));
});

test("UI changes cannot proceed to confirmation without screenshots", async () => {
  const never = () => assert.fail("must reject before confirming");
  const ctx = { cwd, hasUI: true, ui: { confirm: never } };
  await assert.rejects(confirmedWrite(args, undefined, ctx, never, templates, changed), /pr_screenshot/);
  await assert.rejects(confirmedWrite({ ...args, uiChanged: true }, undefined, ctx, never, templates,
    async () => ({ required: false })), /pr_screenshot/);
  await assert.rejects(confirmedWrite(args, undefined, ctx, never, templates, async () => { throw Error("offline"); }), /offline/);
  await assert.rejects(captureScreen({ url: "https://example.org" }, cwd), /No screenshot/);
});

test("detect a locked screen from the IO registry", () => {
  assert.ok(screenLocked("<key>CGSSessionScreenIsLocked</key>\n\t\t\t<true/>"));
  assert.ok(!screenLocked("<key>CGSSessionScreenIsLocked</key>\n\t\t\t<false/>"));
  assert.ok(!screenLocked("<key>kCGSSessionOnConsoleKey</key>\n\t\t\t<true/>"));
});

test("body edits preserve uploaded screenshots", async () => {
  const previous = "![screen](https://github.com/user-attachments/assets/abc)";
  const read = async () => ({ required: true, previous });
  const edit = { action: "github_update_issue", text: "Updated" };
  await assert.rejects(requireScreen(edit, cwd, undefined, undefined, read), /pr_screenshot/);
  await requireScreen({ ...edit, text: previous + "\nUpdated" }, cwd, undefined, undefined, read);
});

test("capture local UI and enforce inline attachment before upload", {
  skip: !existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
}, async t => {
  const server = createServer((_, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end("<body style='background:#258'><h1>Preview</h1></body>");
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const file = await captureScreen({ url: "http://127.0.0.1:" + server.address().port, width: 800, height: 600 }, cwd);
  t.after(() => rm(dirname(file), { recursive: true, force: true }));
  const png = await readFile(file);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 600);
  const markdown = "![After](" + file + ")";
  const submit = text => confirmedWrite({ ...args, text, attachments: [file] }, undefined,
    { cwd, hasUI: true, ui: { confirm: async () => true } }, async plan => {
      assert.deepEqual(plan.images.argv.slice(-2), ["--attach", file]);
      assert.equal(plan.body.body, markdown);
      return { number: 1 };
    }, templates, changed);
  for (const text of ["no embed", "<!-- " + markdown + " -->", "```\n" + markdown + "\n```"]) {
    await assert.rejects(submit(text), /pr_screenshot/);
  }
  assert.equal((await submit(markdown)).number, 1);
  const path = process.env.PATH;
  t.after(() => { process.env.PATH = path; });
  process.env.PATH = dirname(file) + ":" + path;
  await writeFile(dirname(file) + "/gh", `#!/bin/sh
set -eu
case "$1" in
  api)
    case "$4" in
      */compare/*) echo '{"files":[{"filename":"page.tsx"}]}' ;;
      */pulls/1) cat "$(dirname "$0")/published" ;;
      *) exit 2 ;;
    esac ;;
  pr)
    test "$2" = create
    cat >/dev/null
    echo "https://github.com/example/test/pull/1" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const published = dirname(file) + "/published";
  const create = () => confirmedWrite({ ...args, text: markdown, attachments: [file] }, undefined,
    { cwd, hasUI: true, ui: { confirm: async () => true } }, undefined, templates);
  await writeFile(published, JSON.stringify({ body: "![After](https://github.com/user-attachments/assets/test)" }));
  assert.equal((await create()).number, 1);
  await writeFile(published, JSON.stringify({ body: markdown }));
  await assert.rejects(create(), /do not recreate/);
  await appendFile(file, "changed");
  await assert.rejects(submit(markdown), /pr_screenshot/);
  clearScreens();
  await assert.rejects(submit(markdown), /pr_screenshot/);
});

test("Jev complements UI rules and receives only filtered changes", async () => {
  const files = [{ filename: "server/data.ts", patch: "@@ -1,1 +1,1 @@\n untouched\n-old\n+new\n+apiKey = 'placeholder'" }];
  const check = judge => needsScreenshot(files, 300, undefined, judge);
  const answer = choice => ({ answers: { ui: { type: "choice", choice } } });
  assert.equal(await check(async () => answer("visible")), true);
  assert.equal(await check(async request => {
    assert.deepEqual(request.state.changes[0].lines, ["-old", "+new", "[redacted]"]);
    return answer("internal");
  }), false);
  let calls = 0;
  const never = async () => { calls++; return answer("internal"); };
  assert.equal(await needsScreenshot([{ filename: "page.tsx" }], 300, undefined, never), true);
  assert.equal(await needsScreenshot(files, 1, undefined, never), true);
  assert.equal(await needsScreenshot([{ filename: ".env.local", patch: "+abc" }], 300, undefined, never), true);
  assert.equal(await needsScreenshot([{ filename: "data.js", patch: "+" + "a".repeat(24001) }], 300, undefined, never), true);
  assert.equal(calls, 0);
  assert.equal(await check(undefined), false);
  assert.equal(await check(async () => { throw Error("network"); }), true);
  assert.equal(await check(async () => answer("unknown")), true);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(needsScreenshot(files, 300, controller.signal, never), { name: "AbortError" });
});

test("Jev respects disabled, offline and alternate judge settings", () => {
  const settings = { getModelRole: () => "typesafe/jev-latest", getGlobalSettings: () => ({}), getProjectSettings: () => ({}) };
  assert.equal(jevEnabled(settings, [], {}), true);
  for (const flag of ["--offline", "--no-judge"]) assert.equal(jevEnabled(settings, [flag], {}), false);
  assert.equal(jevEnabled(settings, [], { PI_OFFLINE: "1" }), false);
  assert.equal(jevEnabled({ ...settings, getProjectSettings: () => ({ models: { noJudge: true } }) }, [], {}), false);
  assert.equal(jevEnabled({ ...settings, getModelRole: () => "local" }, [], {}), false);
});
