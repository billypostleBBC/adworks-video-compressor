const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  AD_UNITS,
  AGGRESSIVE_COMPRESSION,
  OUTPUT_TARGET_BYTES,
  buildEstimatedExportItems,
  buildExportPlan,
  buildMp4Args,
  buildMp4ArgsForCrf,
  buildPosterArgs,
  buildWebmArgs,
  buildWebmArgsForCrf,
  estimateOutputSizeBytes,
  getAdUnitsByKeys,
  listInputVideos,
  outputDirForSelection,
  recommendedCompressionForTarget
} = require("../src/encoder");

test("listInputVideos accepts only top-level mov and mp4 files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wvc-"));
  await fs.writeFile(path.join(root, "clip.mov"), "");
  await fs.writeFile(path.join(root, "clip.MP4"), "");
  await fs.writeFile(path.join(root, "notes.txt"), "");
  await fs.mkdir(path.join(root, "nested"));
  await fs.writeFile(path.join(root, "nested", "ignored.mov"), "");

  const videos = await listInputVideos({ type: "folder", path: root });

  assert.deepEqual(
    videos.map((filePath) => path.basename(filePath)).sort(),
    ["clip.MP4", "clip.mov"].sort()
  );
});

test("single file selection rejects unsupported file types", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wvc-"));
  const txt = path.join(root, "notes.txt");
  await fs.writeFile(txt, "");

  const videos = await listInputVideos({ type: "file", path: txt });

  assert.deepEqual(videos, []);
});

test("multi-file selection accepts only mov and mp4 files", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wvc-"));
  const mov = path.join(root, "clip.mov");
  const mp4 = path.join(root, "clip.mp4");
  const txt = path.join(root, "notes.txt");
  await fs.writeFile(mov, "");
  await fs.writeFile(mp4, "");
  await fs.writeFile(txt, "");

  const videos = await listInputVideos({ type: "files", paths: [mov, txt, mp4] });

  assert.deepEqual(videos, [mov, mp4]);
});

test("outputDirForSelection keeps exports out of the source files", () => {
  assert.equal(
    outputDirForSelection({ type: "file", path: "/work/source/clip.mov" }),
    path.join("/work/source", "adworks-video-exports")
  );
  assert.equal(
    outputDirForSelection({ type: "folder", path: "/work/source" }),
    path.join("/work/source", "adworks-video-exports")
  );
  assert.equal(
    outputDirForSelection({
      type: "files",
      paths: ["/work/source/clip-a.mov", "/work/source/clip-b.mp4"]
    }),
    path.join("/work/source", "adworks-video-exports")
  );
});

test("getAdUnitsByKeys returns supported AdWorks units in catalogue order", () => {
  assert.deepEqual(
    getAdUnitsByKeys(["billboard", "mpu", "unknown"]).map((unit) => unit.key),
    ["mpu", "billboard"]
  );
  assert.deepEqual(getAdUnitsByKeys([]), []);
});

test("buildExportPlan creates MP4, WebM, and poster exports for selected ad units", () => {
  const source = "/work/source/launch.mov";
  const plan = buildExportPlan(source, "/work/source/adworks-video-exports", [
    "mpu",
    "wide-1024x400",
    "billboard"
  ]);

  assert.equal(plan.length, 9);
  assert.deepEqual(
    plan.map((item) => path.basename(item.outputPath)),
    [
      "launch-mpu-300x250.mp4",
      "launch-mpu-300x250.webm",
      "launch-mpu-300x250-poster.jpg",
      "launch-billboard-970x250.mp4",
      "launch-billboard-970x250.webm",
      "launch-billboard-970x250-poster.jpg",
      "launch-wide-1024x400-1024x400.mp4",
      "launch-wide-1024x400-1024x400.webm",
      "launch-wide-1024x400-1024x400-poster.jpg"
    ]
  );
  assert.equal(plan[2].args[2], "0");
  assert.equal(plan[0].targetBytes, OUTPUT_TARGET_BYTES);
  assert.equal(plan[0].currentCrf, AGGRESSIVE_COMPRESSION.mp4Crf);
  assert.equal(plan[1].currentCrf, AGGRESSIVE_COMPRESSION.webmCrf);
});

test("buildEstimatedExportItems estimates MP4 and WebM output size separately", () => {
  const estimates = buildEstimatedExportItems("/work/source/launch.mov", ["mpu"], 30);

  assert.equal(estimates.length, 2);
  assert.deepEqual(
    estimates.map((item) => item.kind),
    ["mp4", "webm"]
  );
  assert.equal(estimates[0].fileName, "launch-mpu-300x250.mp4");
  assert.equal(estimates[1].fileName, "launch-mpu-300x250.webm");
  assert(Number.isInteger(estimates[0].estimatedSizeBytes));
  assert(Number.isInteger(estimates[1].estimatedSizeBytes));
  assert.notEqual(estimates[0].estimatedSizeBytes, estimates[1].estimatedSizeBytes);
});

test("estimateOutputSizeBytes returns null when duration is unavailable", () => {
  assert.equal(
    estimateOutputSizeBytes({
      durationSeconds: null,
      width: 300,
      height: 250,
      kind: "mp4"
    }),
    null
  );
});

test("estimateOutputSizeBytes accounts for retained audio", () => {
  const withAudio = estimateOutputSizeBytes({
    durationSeconds: 30,
    width: 300,
    height: 250,
    kind: "mp4"
  });
  const withoutAudio = estimateOutputSizeBytes({
    durationSeconds: 30,
    width: 300,
    height: 250,
    kind: "mp4",
    settings: {
      ...AGGRESSIVE_COMPRESSION,
      stripAudio: true
    }
  });

  assert(withAudio > withoutAudio);
});

test("recommendedCompressionForTarget calculates stronger per-codec CRF values for oversize outputs", () => {
  const recommendation = recommendedCompressionForTarget({
    actualSizeBytes: OUTPUT_TARGET_BYTES * 2,
    kind: "mp4",
    currentCrf: AGGRESSIVE_COMPRESSION.mp4Crf
  });

  assert.equal(recommendation.kind, "mp4");
  assert(recommendation.recommendedCrf > AGGRESSIVE_COMPRESSION.mp4Crf);
  assert(recommendation.recommendedCrf <= 45);
  assert.equal(
    recommendedCompressionForTarget({
      actualSizeBytes: OUTPUT_TARGET_BYTES,
      kind: "webm",
      currentCrf: AGGRESSIVE_COMPRESSION.webmCrf
    }),
    null
  );
});

test("buildMp4Args retains audio with quality-raised h264 settings and constrains width without cropping", () => {
  const args = buildMp4Args({
    inputPath: "/in/clip.mov",
    outputPath: "/out/clip-mpu-300x250.mp4",
    width: 300,
    height: 250,
    settings: AGGRESSIVE_COMPRESSION
  });

  assert(args.includes("-c:v"));
  assert(args.includes("libx264"));
  assert(args.includes("slow"));
  assert(args.includes("-pix_fmt"));
  assert(args.includes("yuv420p"));
  assert(args.includes("+faststart"));
  assert(args.join(" ").includes("scale=trunc(300/2)*2:-2"));
  assert(!args.join(" ").includes("crop="));
  assert(!args.includes("-an"));
  assert(args.includes("-c:a"));
  assert(args.includes("aac"));
  assert(args.includes("-b:a"));
  assert(args.includes("64k"));
  assert(args.includes("28"));
});

test("buildWebmArgs retains audio with quality-raised vp9 settings and constrains width without cropping", () => {
  const args = buildWebmArgs({
    inputPath: "/in/clip.mov",
    outputPath: "/out/clip-hpu-300x600.webm",
    width: 300,
    height: 600,
    settings: AGGRESSIVE_COMPRESSION
  });

  assert(args.includes("libvpx-vp9"));
  assert(args.join(" ").includes("scale=trunc(300/2)*2:-2"));
  assert(!args.join(" ").includes("crop="));
  assert(!args.includes("-an"));
  assert(args.includes("-c:a"));
  assert(args.includes("libopus"));
  assert(args.includes("-b:a"));
  assert(args.includes("64k"));
  assert(args.includes("41"));
});

test("CRF-specific builders preserve unit scaling while overriding only the requested codec CRF", () => {
  const unit = AD_UNITS.find((item) => item.key === "billboard");
  const mp4Args = buildMp4ArgsForCrf({
    inputPath: "/in/clip.mov",
    outputPath: "/out/clip.mp4",
    unit,
    crf: 41
  });
  const webmArgs = buildWebmArgsForCrf({
    inputPath: "/in/clip.mov",
    outputPath: "/out/clip.webm",
    unit,
    crf: 56
  });

  assert(mp4Args.join(" ").includes("scale=-2:trunc(250/2)*2"));
  assert(webmArgs.join(" ").includes("scale=-2:trunc(250/2)*2"));
  assert(mp4Args.includes("41"));
  assert(webmArgs.includes("56"));
});

test("buildPosterArgs captures a height-constrained ad-unit jpg at the requested timestamp", () => {
  const args = buildPosterArgs({
    inputPath: "/in/clip.mov",
    outputPath: "/out/clip-poster.jpg",
    width: 970,
    height: 250,
    resizeBy: "height",
    timestampSeconds: 3
  });

  assert.deepEqual(args.slice(0, 4), ["-y", "-ss", "3", "-i"]);
  assert(args.join(" ").includes("scale=-2:trunc(250/2)*2"));
  assert(!args.join(" ").includes("crop="));
  assert(args.includes("-frames:v"));
  assert(args.includes("1"));
});

test("horizontal exports constrain height while HPU exports constrain width", () => {
  const plan = buildExportPlan("/work/source/launch.mov", "/work/source/adworks-video-exports", [
    "hpu",
    "billboard",
    "wide-1024x400"
  ]);
  const hpuMp4 = plan.find((job) => job.outputPath.endsWith("hpu-300x600.mp4"));
  const billboardMp4 = plan.find((job) => job.outputPath.endsWith("billboard-970x250.mp4"));
  const wideMp4 = plan.find((job) => job.outputPath.endsWith("wide-1024x400-1024x400.mp4"));

  assert(hpuMp4.args.join(" ").includes("scale=trunc(300/2)*2:-2"));
  assert(billboardMp4.args.join(" ").includes("scale=-2:trunc(250/2)*2"));
  assert(wideMp4.args.join(" ").includes("scale=-2:trunc(400/2)*2"));
});

test("AdWorks unit catalogue includes the core requested units", () => {
  assert.deepEqual(
    AD_UNITS.map((unit) => unit.key),
    ["mpu", "hpu", "billboard", "wide-1024x400", "interscroller"]
  );
});
