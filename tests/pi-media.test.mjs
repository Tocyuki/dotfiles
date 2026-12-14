import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { editMedia } from "../ansible/files/pi/workspace/media.mjs";

test("Pi edits local media and preserves existing files", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-media-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
  const read = name => readFile(join(cwd, name));
  const input = "元 [1].png";
  run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x240", "-frames:v", "1", input);
  const original = await read(input);
  const args = { input, output: "cropped.webp", crop: { x: 10, y: 10, width: 200, height: 100 },
    rotate: 90, width: 50, quality: 80 };
  await editMedia("image", args, cwd);
  assert.equal(run("magick", "identify", "-format", "%m %wx%h", args.output), "WEBP 50x100");
  assert.deepEqual(await read(input), original);
  await assert.rejects(editMedia("image", args, cwd), /already exists/);
  await assert.rejects(editMedia("image", { input, output: input }, cwd), /already exists/);
  await assert.rejects(editMedia("image", { input, output: "bad.txt" }, cwd), /Unsupported/);

  run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=24",
    "-f", "lavfi", "-i", "sine", "-t", "2", "-c:v", "libx264", "source.mp4");
  const before = await read("source.mp4");
  const probe = file => JSON.parse(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", file)).streams;
  assert.equal(probe("source.mp4").length, 2);
  await editMedia("video", { input: "source.mp4", output: "clip.mp4", start: 0.5,
    duration: 1, width: 160, mute: true }, cwd);
  const streams = probe("clip.mp4");
  assert.equal(streams.length, 1);
  const [video] = streams;
  assert.deepEqual([video.codec_name, video.width, video.height], ["h264", 160, 120]);
  assert.ok(Math.abs(Number(video.duration) - 1) < 0.05);
  assert.deepEqual(await read("source.mp4"), before);
  assert.ok(!(await readdir(cwd)).some(name => name.startsWith(".pi-edit-")));
});

import { generateMedia } from "../ansible/files/pi/workspace/media.mjs";

test("generation rejects invalid inputs before loading any model", async () => {
  const video = { output: "sample.mp4", prompt: "ocean waves" };
  for (const patch of [{ frames: 8 }, { frames: 85 }, { height: 481 }, { width: 0 },
    { height: 832 }, { seed: -1 }, { steps: 0 }, { prompt: " " }, { output: "test.png" }]) {
    await assert.rejects(generateMedia("video", { ...video, ...patch }, tmpdir()), /Invalid|exceeds|Expected/);
  }
  await assert.rejects(generateMedia("image", video, tmpdir()), /Expected .png/);
});
