import { verifyPublishedScreen } from "./pr-screenshots.mjs";
import { execFile } from "node:child_process";
import { lstat, open } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const formats = { png: "89504e470d0a1a0a", jpg: "ffd8ff", jpeg: "ffd8ff", gif: "47494638", webp: "52494646" };

async function imagePath(cwd, path) {
  const file = resolve(cwd, path);
  const extension = file.split(".").pop().toLowerCase();
  if (!Object.hasOwn(formats, extension) || /[#\r\n]/.test(file) || !(await lstat(file)).isFile()) {
    throw Error("Expected a local PNG, JPEG, GIF or WebP file without #");
  }
  const handle = await open(file, "r");
  try {
    const bytes = Buffer.alloc(12);
    await handle.read(bytes);
    if (!bytes.toString("hex").startsWith(formats[extension]) ||
        (extension === "webp" && bytes.toString("ascii", 8) !== "WEBP")) throw Error("Invalid image header");
  } finally {
    await handle.close();
  }
  return file;
}

async function readTarget(repo, id, signal) {
  const { stdout } = await exec("gh", ["api", "--hostname", "github.com", "repos/" + repo + "/issues/" + id,
    "--jq", "{body, pull_request}"], { signal, timeout: 30000 });
  return JSON.parse(stdout);
}

export async function prepareImages(args, cwd, signal, read = readTarget) {
  const { action, repo, id, text = "", attachments = [] } = args;
  if (!action.startsWith("github_")) {
    if (attachments.length) throw Error("Attachments require a GitHub action");
    return;
  }
  if (!Array.isArray(attachments) || attachments.length > 50) throw Error("Expected up to 50 attachments");
  const edit = action === "github_update_issue";
  const comment = action === "github_comment";
  const imageSyntax = /!\[|<img\b|github\.com\/user-attachments\/|https?:\/\/[^\s<>]+\.(?:png|jpe?g|webp|gif|svg|avif)\b/i;
  if (!attachments.length && !imageSyntax.test(text)) return;
  const files = await Promise.all(attachments.map(path => imagePath(cwd, path)));
  if (new Set(files).size !== files.length) throw Error("Duplicate attachment");
  const target = edit || comment ? await read(repo, id, signal) : undefined;
  // Retain existing images when editing a body. Only newly attached local files
  // can introduce image references. gh rewrites these in place on upload.
  let previous = edit ? target.body ?? "" : "";
  const remaining = text.replace(/!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^()\n]+))\)|<img\b[^>]*>|https?:\/\/[^\s<>)]*/gi,
    (reference, angle, plain) => {
      if (previous.includes(reference)) {
        previous = previous.replace(reference, "");
        return "";
      }
      const path = angle || plain;
      return path && files.includes(resolve(cwd, path)) ? "" : reference;
    });
  if (imageSyntax.test(remaining)) throw Error("Use attachments and ![alt](./file.png) for new images. External images are not accepted.");
  if (!files.length) return;
  const kind = target ? (target.pull_request ? "pr" : "issue") : action === "github_create_pr" ? "pr" : "issue";
  const verb = edit ? "edit" : comment ? "comment" : "create";
  const argv = [kind, verb, ...(target ? [String(id)] : []), "--repo", "github.com/" + repo];
  if (!comment && args.title) argv.push("--title", args.title);
  if (action === "github_create_pr") argv.push("--base", args.base, "--head", args.head);
  if (text) argv.push("--body-file", "-");
  for (const file of files) argv.push("--attach", file);
  return { argv, cwd, files };
}

export async function uploadImages({ argv, cwd, verify }, text, signal) {
  const pending = exec("gh", argv, { cwd, signal, timeout: 180000, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  pending.child.stdin.on("error", () => {});
  pending.child.stdin.end(text ?? "");
  const url = stdout => stdout?.match(/https:\/\/github\.com\/[^\s]+\/(?:pull|issues)\/\d+(?:#issuecomment-\d+)?/)?.[0];
  let html_url;
  try {
    const { stdout } = await pending;
    html_url = url(stdout);
  } catch (error) {
    throw Error("gh --attach failed. Check for partial uploads before retrying. " + (url(error.stdout) ?? ""));
  }
  const number = Number(html_url?.match(/\/(\d+)(?:#|$)/)?.[1]) || undefined;
  if (verify) {
    try {
      if (!number) throw Error("Missing PR number");
      await verifyPublishedScreen(verify.repo, number, verify.path, signal);
    } catch {
      throw Error("PR submitted but screenshot could not be verified. Inspect the existing PR, do not recreate it. " + (html_url ?? ""));
    }
  }
  return { html_url, number };
}
