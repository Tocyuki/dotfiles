import { uploadImages } from "./github-images.mjs";
import { readFile } from "node:fs/promises";
import { root } from "./runtime.mjs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const privateDir = join(root, "private");
const credentials = async name => (await readFile(join(privateDir, name), "utf8")).trim();
const segment = value => {
  if (!/^[a-zA-Z0-9_@.-]+$/.test(value || "") || /^\.+$/.test(value)) throw Error("Invalid identifier");
  return encodeURIComponent(value);
};

async function request(url, headers, body, signal, method = body ? "POST" : "GET") {
  const response = await fetch(url, {
    headers, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(30000), ...(signal ? [signal] : [])]),
    method, body,
  });
  if (!response.ok) throw Error(new URL(url).hostname + ": HTTP " + response.status);
  return response.json();
}

let cached;
async function googleToken(signal) {
  if (cached?.until > Date.now()) return cached.token;
  const { client_id, client_secret, refresh_token } = JSON.parse(await credentials("google.json"));
  const data = await request("https://oauth2.googleapis.com/token", {},
    new URLSearchParams({ client_id, client_secret, refresh_token, grant_type: "refresh_token" }), signal);
  cached = { token: data.access_token, until: Date.now() + (data.expires_in - 60) * 1000 };
  return cached.token;
}

export async function slack(method, args, signal) {
  // Keep existing bot delivery for notifications. Search and edits use the user identity.
  const token = (method === "chat.postMessage" && process.env.SLACK_BOT_TOKEN)
    || process.env.SLACK_USER_TOKEN || process.env.SLACK_BOT_TOKEN || await credentials("slack-token");
  const result = await request("https://slack.com/api/" + segment(method),
    { Authorization: "Bearer " + token }, new URLSearchParams(args), signal);
  if (!result.ok) throw Error("Slack: " + result.error);
  return result;
}

export async function query(service, { q = "", id, repo, start, end }, signal) {
  if (service === "slack") {
    if (id) return (await slack("conversations.history", { channel: id, limit: 15 }, signal)).messages;
    if (q) return (await slack("search.messages", { query: q, count: 10 }, signal)).messages.matches;
    return (await slack("conversations.list", { limit: 100, exclude_archived: true }, signal))
      .channels.map(({ id, name }) => ({ id, name }));
  }
  if (service === "notion") {
    const token = process.env.NOTION_API_KEY || await credentials("notion-token");
    const path = id ? "blocks/" + segment(id) + "/children?page_size=50" : "search";
    const data = await request("https://api.notion.com/v1/" + path,
      { Authorization: "Bearer " + token, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
      id ? undefined : JSON.stringify({ query: q, page_size: 15 }), signal);
    return data.results.map(item => {
      const rich = item[item.type]?.rich_text ?? item.title ??
        Object.values(item.properties ?? {}).find(prop => prop.type === "title")?.title ?? [];
      return { id: item.id, url: item.url, children: item.has_children, text: rich.map(r => r.plain_text).join("") };
    });
  }
  if (service === "github") {
    if (repo && !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw Error("Expected owner/repo");
    if (id && (!repo || !/^\d+$/.test(id))) throw Error("Specify repo and issue or PR number");
    const params = new URLSearchParams({ q: [q, repo ? "repo:" + repo : ""].join(" ").trim() || "involves:@me", per_page: 10 });
    const path = id ? "repos/" + repo + "/issues/" + id : "search/issues?" + params;
    const result = JSON.parse((await exec("gh", ["api", "--hostname", "github.com", path], { signal })).stdout);
    return id ? { title: result.title, body: result.body, state: result.state, url: result.html_url }
      : result.items.map(({ title, html_url, state }) => ({ title, html_url, state }));
  }
  const headers = { Authorization: "Bearer " + await googleToken(signal) };
  const get = (base, args) => request(base + "?" + new URLSearchParams(args), headers, undefined, signal);
  if (service === "gmail") {
    const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
    if (id) {
      const message = await get(base + "/" + segment(id), { format: "full" });
      const text = part => part.mimeType === "text/plain" && part.body.data
        ? Buffer.from(part.body.data, "base64url").toString("utf8") : (part.parts ?? []).map(text).join("");
      return { id, text: text(message.payload) || message.snippet };
    }
    const list = await get(base, { q, maxResults: 8 });
    return Promise.all((list.messages ?? []).map(async ({ id }) => {
      const m = await get(base + "/" + segment(id), { format: "metadata" });
      return { id, headers: m.payload.headers.filter(h => /^(date|from|subject)$/i.test(h.name)), snippet: m.snippet };
    }));
  }
  if (service === "calendar") {
    const base = "https://www.googleapis.com/calendar/v3/calendars/" + segment(id || "primary") + "/events";
    const params = { q, singleEvents: true, orderBy: "startTime", maxResults: 20,
      timeMin: start || new Date().toISOString(), fields: "items(id,summary,start,end,location,htmlLink)" };
    if (end) params.timeMax = end;
    return (await get(base, params)).items;
  }
  if (service === "drive") {
    const base = "https://www.googleapis.com/drive/v3/files";
    if (id) {
      const meta = await get(base + "/" + segment(id), { fields: "id,name,mimeType,webViewLink,description" });
      if (meta.mimeType === "application/vnd.google-apps.document") {
        const doc = await get("https://docs.googleapis.com/v1/documents/" + segment(id), {});
        meta.text = doc.body.content.flatMap(c => c.paragraph?.elements?.map(e => e.textRun?.content) ?? []).join("");
      }
      return meta;
    }
    const name = q.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
    return (await get(base, { q: "trashed = false" + (q ? " and name contains '" + name + "'" : ""),
      pageSize: 20, fields: "files(id,name,mimeType,webViewLink,modifiedTime)", orderBy: "modifiedTime desc" })).files;
  }
  throw Error("Unknown service");
}

export async function writeRequest({ url, method, body, contentType, images }, signal) {
  if (images) return uploadImages(images, body.body, signal);
  if (url.startsWith("repos/")) {
    const pending = exec("gh", ["api", "--hostname", "github.com", "--method", method, url, "--input", "-"],
      { signal, timeout: 30000 });
    pending.child.stdin.on("error", () => {});
    pending.child.stdin.end(JSON.stringify(body));
    return JSON.parse((await pending).stdout);
  }
  const hostname = new URL(url).hostname;
  const headers = { "Content-Type": contentType || "application/json" };
  if (hostname === "api.notion.com") {
    headers.Authorization = "Bearer " + (process.env.NOTION_API_KEY || await credentials("notion-token"));
    headers["Notion-Version"] = "2025-09-03";
  } else {
    if (!["gmail.googleapis.com", "www.googleapis.com", "docs.googleapis.com"].includes(hostname)) throw Error("Unknown API");
    headers.Authorization = "Bearer " + await googleToken(signal);
  }
  return request(url, headers, contentType ? body : JSON.stringify(body), signal, method);
}

export async function updateSlackMessage({ channel, ts, text }, signal, ctx, call = slack) {
  if (!ctx.hasUI) return "Not edited";
  const identity = await call("auth.test", {}, signal);
  const title = "Slack 編集 " + identity.team + " / " + identity.user + " / " + channel + " / " + ts;
  if (!await ctx.ui.confirm(title, text)) return "Not edited";
  signal?.throwIfAborted();
  const edited = await call("chat.update", { channel, ts, text }, signal);
  return "Edited " + edited.ts;
}
