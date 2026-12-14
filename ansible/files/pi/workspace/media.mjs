import { randomInt } from "node:crypto";
import { homedir } from "node:os";
import { execFile } from "node:child_process";
import { link, lstat, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const suffix = path => extname(path).toLowerCase();
const images = new Map([
  [".jpg", "jpeg"], [".jpeg", "jpeg"], [".png", "png"], [".webp", "webp"],
  [".heic", "heic"], [".avif", "avif"], [".tif", "tiff"], [".tiff", "tiff"],
]);

function imageArgs(src, dest, { crop, width, height, rotate, quality }) {
  const coder = images.get(suffix(src));
  if (!coder || !images.has(suffix(dest))) throw Error("Unsupported image format");
  const args = [coder + ":" + src + "[0]", "-auto-orient"];
  if (crop) args.push("-crop", `${crop.width}x${crop.height}+${crop.x}+${crop.y}`, "+repage");
  if (rotate) args.push("-rotate", String(rotate));
  if (width || height) args.push("-resize", `${width ?? ""}x${height ?? ""}`);
  if (quality) args.push("-quality", String(quality));
  return [...args, dest];
}

function videoArgs(src, dest, { start, duration, width, height, mute, crf }) {
  if (![".mp4", ".mov", ".mkv", ".webm", ".m4v"].includes(suffix(src)) ||
      ![".mp4", ".mov", ".mkv"].includes(suffix(dest))) throw Error("Unsupported video format");
  const args = ["-nostdin", "-v", "error", "-n", "-protocol_whitelist", "file",
    "-format_whitelist", "mov,matroska,webm"];
  if (start) args.push("-ss", String(start));
  args.push("-i", src, "-map", "0:v:0");
  if (duration) args.push("-t", String(duration));
  if (mute) args.push("-an");
  else args.push("-map", "0:a:0?", "-c:a", "aac");
  const scale = width && height
    ? `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2`
    : width || height ? `scale=${width ?? -2}:${height ?? -2}` : "pad=ceil(iw/2)*2:ceil(ih/2)*2";
  return [...args, "-vf", scale, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", String(crf ?? 23), dest];
}

export async function editMedia(kind, args, cwd, signal) {
  const input = resolve(cwd, args.input);
  const output = resolve(cwd, args.output);
  if (!(await stat(input)).isFile()) throw Error("Expected a local input file");
  return publish(output, signal, async (dir, dest) => {
    // Fixed names keep user paths out of ImageMagick's filename syntax.
    const src = "input" + suffix(input);
    const image = kind === "image";
    const argv = image ? imageArgs(src, dest, args) : videoArgs(src, dest, args);
    await symlink(input, join(dir, src));
    await exec(image ? "magick" : "ffmpeg", argv, { cwd: dir, signal, timeout: 1800000 });
  });
}

export async function generateMedia(kind, args, cwd, signal) {
  const image = kind === "image";
  const output = resolve(cwd, args.output);
  if (suffix(output) !== (image ? ".png" : ".mp4")) throw Error("Expected " + (image ? ".png" : ".mp4"));
  const { prompt, seed = randomInt(2 ** 31), width = image ? 1024 : 832, height = image ? 1024 : 480,
    steps = image ? 9 : 30, frames = 49 } = args;
  const valid = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000) throw Error("Invalid prompt");
  if (!valid(seed, 0, 2147483647) || !valid(steps, 1, image ? 16 : 50)) throw Error("Invalid seed or steps");
  if (![width, height].every(n => valid(n, 256, image ? 1536 : 832) && n % 16 === 0)
    || (!image && (!valid(frames, 5, 81) || frames % 4 !== 1))) throw Error("Invalid dimensions or frame count");
  if (!image && width * height > 832 * 480) throw Error("Video exceeds 832 × 480 pixels");
  const base = join(homedir(), ".local/share/pi-media");
  const result = await publish(output, signal, async dir => {
    await writeFile(join(dir, "request.json"), JSON.stringify({ kind, prompt, seed, width, height, steps, frames }),
      { mode: 0o600 });
    await exec(join(base, "venv/bin/python"), ["-I", join(base, "generate.py")], {
      cwd: dir, signal, timeout: 3 * 60 * 60 * 1000, maxBuffer: 8 * 1024 * 1024,
      env: { HOME: homedir(), HF_HUB_DISABLE_IMPLICIT_TOKEN: "1", HF_HUB_DISABLE_XET: "1", HF_HUB_DOWNLOAD_TIMEOUT: "120",
        HF_HUB_DISABLE_PROGRESS_BARS: "1", PATH: process.env.PATH + ":/opt/homebrew/bin" },
    });
  });
  return { ...result, seed, width, height, ...(image ? {} : { frames, fps: 16 }) };
}

async function publish(output, signal, render) {
  const exists = await lstat(output).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (exists) throw Error("Output already exists. Choose a new file name.");
  const dir = await mkdtemp(join(dirname(output), ".pi-edit-"));
  try {
    const dest = "result" + suffix(output);
    await render(dir, dest);
    const file = join(dir, dest);
    const { size } = await stat(file);
    if (!size) throw Error("No media produced");
    signal?.throwIfAborted();
    // Publish without replacing a file created during encoding.
    await link(file, output);
    return { output, bytes: size };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
