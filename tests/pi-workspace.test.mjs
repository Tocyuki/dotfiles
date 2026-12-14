import test from "node:test";
import assert from "node:assert/strict";
import { actions, planWrite, confirmedWrite } from "../ansible/files/pi/workspace/writes.mjs";

const fields = {
  title: "日本語の件名", text: "本文\nsecond line", repo: "example/test", id: "123",
  to: "user@example.invalid", head: "feature", base: "main",
  start: "2026-12-15T13:00:00+09:00", end: "2026-12-15T14:00:00+09:00",
};
const cases = {
  notion_create: ["POST", "/v1/pages"],
  notion_append: ["PATCH", "/v1/blocks/123/children"],
  notion_update_paragraph: ["PATCH", "/v1/blocks/123"],
  gmail_draft: ["POST", "/users/me/drafts"],
  gmail_send: ["POST", "/users/me/messages/send"],
  calendar_create: ["POST", "/calendars/primary/events"],
  calendar_update: ["PATCH", "/calendars/primary/events/123"],
  drive_create_text: ["POST", "/upload/drive/v3/files?uploadType=multipart"],
  drive_create_folder: ["POST", "/drive/v3/files"],
  drive_rename: ["PATCH", "/drive/v3/files/123"],
  docs_append: ["POST", "/documents/123:batchUpdate"],
  github_create_issue: ["POST", "repos/example/test/issues"],
  github_update_issue: ["PATCH", "repos/example/test/issues/123"],
  github_comment: ["POST", "repos/example/test/issues/123/comments"],
  github_create_pr: ["POST", "repos/example/test/pulls"],
};

for (const action of actions) {
  test(action, async () => {
    const args = { ...fields, action };
    let calls = 0;
    const execute = async ({ method, url, body }) => {
      calls++;
      assert.equal(method, cases[action][0]);
      assert.ok(url.endsWith(cases[action][1]));
      if (action.startsWith("gmail")) {
        const raw = Buffer.from((body.message ?? body).raw, "base64url").toString();
        assert.ok(raw.startsWith("To: " + args.to + "\r\n"));
        assert.equal(Buffer.from(raw.split("\r\n\r\n")[1], "base64").toString(), args.text);
      }
      if (action === "drive_create_text") assert.ok(body.includes(args.text));
      if (action === "calendar_create") assert.equal(body.start.dateTime, args.start);
      if (action === "notion_append") assert.equal(body.children[0].paragraph.rich_text[0].text.content, args.text);
      if (action === "github_comment") assert.deepEqual(body, { body: args.text });
      return { id: "ok" };
    };
    for (const approved of [null, false, true]) {
      const ctx = { hasUI: approved !== null, ui: { confirm: async (_, detail) => {
        assert.deepEqual(JSON.parse(detail), args);
        return approved;
      } } };
      const r = await confirmedWrite(args, undefined, ctx, execute, async () => ({ templates: [], forms: [] }), async () => ({ required: false }));
      assert.equal(r.status, approved ? "success" : "not_executed");
      assert.equal(calls, approved ? 1 : 0);
    }
  });
}

test("reject invalid destinations, injected headers and invalid dates", () => {
  for (const patch of [
    { action: "gmail_send", to: "a@example.com\r\nBcc: b@example.com" },
    { action: "gmail_send", title: "\nBcc: b@example.com" },
    { action: "calendar_create", start: fields.end },
    { action: "github_comment", repo: "example/.." },
    { action: "drive_rename", id: "../other" },
    { action: "delete" },
  ]) assert.throws(() => planWrite({ ...fields, ...patch }));
});

import { updateSlackMessage } from "../ansible/files/pi/workspace/services.mjs";

test("Slack edit requires UI confirmation and preserves exact ts", async () => {
  const args = { channel: "C123", ts: "1234567890.001200", text: "修正" };
  const calls = [];
  const call = async (method, body) => {
    calls.push([method, body]);
    return method === "auth.test" ? { team: "Example", user: "tester" } : { ts: body.ts };
  };
  const edit = ctx => updateSlackMessage(args, undefined, ctx, call);
  assert.equal(await edit({ hasUI: false }), "Not edited");
  assert.deepEqual(calls, []);
  assert.equal(await edit({ hasUI: true, ui: { confirm: async () => false } }), "Not edited");
  assert.deepEqual(calls, [["auth.test", {}]]);
  assert.equal(await edit({ hasUI: true, ui: { confirm: async (title, text) => {
    assert.match(title, /Example.*tester.*C123.*001200/);
    return text === args.text;
  } } }), "Edited " + args.ts);
  assert.deepEqual(calls.slice(1), [["auth.test", {}], ["chat.update", args]]);
});
