import { judgeUI } from "./jev-ui.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const captures = new Map();
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

async function digest(file) {
  const bytes = await readFile(file);
  if (bytes.length < 33 || bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a") throw Error("Screenshot capture failed");
  return createHash("sha256").update(bytes).digest("hex");
}

export function screenLocked(registry) {
  return /<key>CGSSessionScreenIsLocked<\/key>\s*<true\/>/.test(registry);
}

export async function captureScreen({ url, width = 1440, height = 960 }, cwd, signal) {
  let hint = url ? "Check the local preview URL."
    : "The selection was cancelled, timed out, or macOS screen recording permission is missing.";
  const dir = await mkdtemp(join(tmpdir(), "pi-screen-"));
  const path = join(dir, "screen-" + dir.slice(-6) + ".png");
  const profile = join(dir, "profile");
  try {
    if (url) {
      const page = new URL(url);
      if (!["http:", "https:"].includes(page.protocol) || page.username || page.password ||
          !["localhost", "127.0.0.1", "[::1]"].includes(page.hostname)) {
        throw Error("Use a local preview URL or select a window interactively");
      }
      await exec(chrome, ["--headless", "--no-first-run", "--disable-background-networking",
        "--user-data-dir=" + profile, "--window-size=" + width + "," + height,
        "--virtual-time-budget=4000", "--screenshot=" + path, page.href], { signal, timeout: 45000 });
    } else {
      const { stdout } = await exec("/usr/sbin/ioreg", ["-n", "Root", "-d1", "-a"], { signal, timeout: 10000 });
      if (screenLocked(stdout)) {
        hint = "The Mac screen is locked. Ask the user to unlock it, then retry.";
        throw Error(hint);
      }
      await exec("/usr/sbin/screencapture", ["-i", "-x", "-t", "png", path], { signal, timeout: 120000 });
    }
    captures.set(path, { cwd, hash: await digest(path) });
    return path;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw Error("No screenshot captured. " + hint, { cause: error });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}

export function clearScreens() {
  captures.clear();
}

export function touchesUI({ filename, previous_filename, patch = "" }) {
  return [filename, previous_filename].some(path => {
    if (!path || /(^|\/)(__tests__|tests?|e2e|fixtures|docs)\/|\.(test|spec|stories)\.|\.md$/i.test(path)) return false;
    if (/\.(tsx|jsx|vue|svelte|astro|html?|css|scss|less|sass|styl|xaml|storyboard|xib|hbs|erb|twig|ejs|qml|xml|svg)$/i.test(path)) return true;
    if (/(^|\/)(components?|pages|screens?|layouts?|styles?|views?|ui|themes?|locales|i18n|drawables?)\//i.test(path)) return true;
    return /^(?:\+|-).*(?:<\/?[A-Za-z][\w.-]*[\s/>]|className=|\b(?:SwiftUI|View|Composable|Widget|StyleSheet|createElement|setStatus)\b)/m.test(patch);
  });
}

async function github(endpoint, signal) {
  const { stdout } = await exec("gh", ["api", "--hostname", "github.com", endpoint],
    { timeout: 30000, maxBuffer: 32 * 1024 * 1024, signal });
  return JSON.parse(stdout);
}

export async function needsScreenshot(files, limit, signal, judge) {
  if (!Array.isArray(files)) throw Error("Could not verify PR changes");
  if (files.length >= limit || files.some(touchesUI)) return true;
  return judge ? judgeUI(files, signal, judge) : false;
}

export async function inspectPR({ action, repo, base, head, id, uiChanged }, signal, judge) {
  const root = "repos/" + repo;
  if (action === "github_create_pr") {
    const range = encodeURIComponent(base) + "..." + encodeURIComponent(head);
    const { files } = await github(root + "/compare/" + range, signal);
    return { required: await needsScreenshot(files, 300, signal, uiChanged ? undefined : judge) };
  }
  const issue = await github(root + "/issues/" + id, signal);
  if (!issue.pull_request) return;
  const files = await github(root + "/pulls/" + id + "/files?per_page=100", signal);
  return { required: await needsScreenshot(files, 100, signal, uiChanged ? undefined : judge), previous: issue.body ?? "" };
}

function visibleImages(text) {
  const visible = text.replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)|`[^`\n]*`/g, "")
    .replace(/^(?: {4}|\t).*$/gm, "");
  return [...visible.matchAll(/(?<!\\)!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^()\n]+))\)/gm)]
    .map(m => m[1] || m[2]);
}

export async function requireScreen(args, cwd, images, signal, inspect = inspectPR) {
  const create = args.action === "github_create_pr";
  if (!create && !(args.action === "github_update_issue" && (args.text !== undefined || args.uiChanged))) return;
  const diff = await inspect(args, signal);
  if (!diff || !(diff.required || args.uiChanged)) return;
  const refs = visibleImages(args.text ?? "");
  const existing = visibleImages(diff.previous ?? "").filter(path => path.startsWith("https://github.com/user-attachments/"));
  if (!create && !args.uiChanged && existing.length && existing.every(path => refs.includes(path))) return;
  for (const ref of refs) {
    const path = resolve(cwd, ref);
    const capture = captures.get(path);
    if (capture?.cwd === cwd && images?.files.includes(path) && capture.hash === await digest(path)) return path;
  }
  throw Error("UI changed. Use pr_screenshot in this workspace, inspect it, then include its path in attachments and ![changed UI](path) in the PR body.");
}

export async function verifyPublishedScreen(repo, number, path, signal) {
  const pr = await github("repos/" + repo + "/pulls/" + number, signal);
  if (!pr.body || pr.body.includes(path) ||
      !visibleImages(pr.body).some(ref => ref.startsWith("https://github.com/user-attachments/"))) {
    throw Error("Screenshot missing from PR body");
  }
}
