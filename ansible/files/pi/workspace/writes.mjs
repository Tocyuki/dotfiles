import { requireScreen } from "./pr-screenshots.mjs";
import { prepareImages } from "./github-images.mjs";
import { githubTemplates, checkTemplate } from "./github-templates.mjs";
import { randomUUID } from "node:crypto";
import { writeRequest } from "./services.mjs";

export const actions = [
  "notion_create", "notion_append", "notion_update_paragraph",
  "gmail_draft", "gmail_send", "calendar_create", "calendar_update",
  "drive_create_text", "drive_create_folder", "drive_rename", "docs_append",
  "github_create_issue", "github_update_issue", "github_comment", "github_create_pr",
];

function required(value, key) {
  if (typeof value !== "string" || !value.trim()) throw Error("Missing " + key);
  return value;
}

function identifier(value) {
  if (!/^[a-zA-Z0-9_@.-]+$/.test(required(value, "id")) || /^\.+$/.test(value)) throw Error("Invalid id");
  return encodeURIComponent(value);
}

function email(to, title, text) {
  const recipients = required(to, "to").split(",").map(a => a.trim());
  if (recipients.some(a => !/^[a-zA-Z0-9_.+%-]+@[a-zA-Z0-9.-]+$/.test(a))) throw Error("Invalid recipient");
  const subject = required(title, "title").match(/.{1,12}/gu);
  if (/[\r\n]/.test(title)) throw Error("Invalid subject");
  const encoded = subject.map(s => "=?UTF-8?B?" + Buffer.from(s).toString("base64") + "?=").join("\r\n ");
  const message = [
    "To: " + recipients.join(", "), "Subject: " + encoded, "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "",
    Buffer.from(required(text, "text")).toString("base64").match(/.{1,76}/g).join("\r\n"),
  ].join("\r\n");
  return { raw: Buffer.from(message).toString("base64url") };
}

function richText(text) {
  return required(text, "text").match(/[\s\S]{1,1000}/gu)
    .map(content => ({ type: "text", text: { content } }));
}

// Endpoints and verbs are fixed here. Neither URLs nor credentials come from the model.
export function planWrite({ action, id, repo, title, text, to, start, end, calendar, head, base, attachments }) {
  if (!actions.includes(action)) throw Error("Unknown action");
  const post = (url, body, method = "POST") => ({ url, body, method });
  if (action.startsWith("notion_")) {
    const root = "https://api.notion.com/v1/";
    const block = identifier(id);
    if (action === "notion_update_paragraph") {
      return post(root + "blocks/" + block, { paragraph: { rich_text: richText(text) } }, "PATCH");
    }
    const children = text ? [{ object: "block", type: "paragraph", paragraph: { rich_text: richText(text) } }] : [];
    if (action === "notion_append") {
      required(text, "text");
      return post(root + "blocks/" + block + "/children", { children }, "PATCH");
    }
    return post(root + "pages", { parent: { page_id: id }, properties: { title: { title: richText(title) } }, children });
  }
  if (action.startsWith("gmail_")) {
    const message = email(to, title, text);
    const root = "https://gmail.googleapis.com/gmail/v1/users/me/";
    return action === "gmail_draft" ? post(root + "drafts", { message }) : post(root + "messages/send", message);
  }
  if (action.startsWith("calendar_")) {
    const url = "https://www.googleapis.com/calendar/v3/calendars/" + identifier(calendar || "primary") + "/events";
    const data = {};
    if (title) data.summary = title;
    if (text !== undefined) data.description = text;
    if (start || end || action === "calendar_create") {
      if (![start, end].every(t => /T.*(Z|[+-]\d\d:\d\d)$/.test(t)) || !(Date.parse(start) < Date.parse(end))) {
        throw Error("Specify start and end in RFC3339 with offset");
      }
      data.start = { dateTime: start };
      data.end = { dateTime: end };
    }
    if (!Object.keys(data).length) throw Error("Missing event changes");
    if (action === "calendar_update") return post(url + "/" + identifier(id), data, "PATCH");
    required(title, "title");
    return post(url, data);
  }
  if (action === "docs_append") {
    return post("https://docs.googleapis.com/v1/documents/" + identifier(id) + ":batchUpdate", {
      requests: [{ insertText: { endOfSegmentLocation: {}, text: required(text, "text") } }],
    });
  }
  if (action.startsWith("drive_")) {
    const root = "https://www.googleapis.com/drive/v3/files";
    const meta = { name: required(title, "title") };
    if (action === "drive_rename") return post(root + "/" + identifier(id), meta, "PATCH");
    if (id) { identifier(id); meta.parents = [id]; }
    if (action === "drive_create_folder") return post(root, { ...meta, mimeType: "application/vnd.google-apps.folder" });
    const boundary = randomUUID();
    const body = ["--" + boundary, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify(meta),
      "--" + boundary, "Content-Type: text/plain; charset=UTF-8", "", required(text, "text"), "--" + boundary + "--", ""].join("\r\n");
    return { ...post("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", body),
      contentType: "multipart/related; boundary=" + boundary };
  }
  if (!/^[\w-]+\/[\w.-]+$/.test(repo || "") || /\/\.+$/.test(repo)) throw Error("Expected owner/repo");
  const root = "repos/" + repo;
  if (action === "github_create_pr") return post(root + "/pulls", {
    title: required(title, "title"), body: text, head: required(head, "head"), base: required(base, "base"),
  });
  if (action === "github_create_issue") return post(root + "/issues", { title: required(title, "title"), body: text });
  if (!/^[1-9]\d*$/.test(id ?? "")) throw Error("Expected issue or PR number");
  const path = root + "/issues/" + id;
  if (action === "github_comment") return post(path + "/comments", { body: attachments?.length ? text : required(text, "text") });
  if (!title && !text && !attachments?.length) throw Error("Missing issue changes");
  return post(path, { title, body: text }, "PATCH");
}

export async function confirmedWrite(args, signal, ctx, execute = writeRequest, load = githubTemplates, inspect) {
  const plan = planWrite(args);
  if (!ctx.hasUI) return { status: "not_executed" };
  if (args.action === "github_create_issue" || args.action === "github_create_pr") {
    const kind = args.action === "github_create_issue" ? "issue" : "pr";
    const template = checkTemplate(args, await load(args.repo, kind, signal));
    if (template) args = { ...args, template };
  }
  const images = await prepareImages(args, ctx.cwd ?? process.cwd(), signal);
  if (images) {
    plan.images = images;
    args = { ...args, attachments: images.files };
  }
  const screenshot = await requireScreen(args, ctx.cwd ?? process.cwd(), images, signal, inspect);
  const preview = JSON.stringify(args, null, 2);
  if (/[\u202a-\u202e\u2066-\u2069]/.test(preview)) throw Error("Unsupported bidirectional formatting");
  if (!await ctx.ui.confirm("実行しますか？ " + args.action, preview)) return { status: "not_executed" };
  signal?.throwIfAborted();
  if (screenshot) {
    await requireScreen(args, ctx.cwd ?? process.cwd(), images, signal, async () => ({ required: true }));
    images.verify = { repo: args.repo, path: screenshot };
  }
  const response = await execute(plan, signal);
  return { status: "success", id: response.id ?? response.documentId ?? response.results?.[0]?.id,
    number: response.number, url: response.html_url ?? response.url ?? response.htmlLink };
}
