const fs = require("node:fs/promises");
const path = require("node:path");

const ACCEPTED_EXTENSIONS = new Set([".mov", ".mp4"]);

const EXPORT_OUTPUT_DIR = "adworks-video-exports";

const AD_UNITS = [
  { key: "mpu", label: "MPU", width: 300, height: 250, resizeBy: "width" },
  { key: "hpu", label: "HPU", width: 300, height: 600, resizeBy: "width" },
  { key: "billboard", label: "Billboard", width: 970, height: 250, resizeBy: "height" },
  { key: "wide-1024x400", label: "Wide 1024x400", width: 1024, height: 400, resizeBy: "height" },
  { key: "interscroller", label: "Interscroller", width: 320, height: 480, resizeBy: "width" }
];

const DEFAULT_AD_UNIT_KEYS = ["mpu", "hpu", "billboard", "wide-1024x400", "interscroller"];
const OUTPUT_TARGET_BYTES = 1024 * 1024;

const SIZE_ESTIMATE_MODEL = {
  mp4: {
    referenceCrf: 23,
    referenceKbpsPerMegapixel: 1800,
    minimumKbps: 18,
    overheadBytes: 24 * 1024,
    maxCrf: 45
  },
  webm: {
    referenceCrf: 32,
    referenceKbpsPerMegapixel: 1400,
    minimumKbps: 12,
    overheadBytes: 16 * 1024,
    maxCrf: 63
  }
};

const AGGRESSIVE_COMPRESSION = {
  mp4Crf: 28,
  webmCrf: 41,
  mp4Preset: "slow",
  stripAudio: false,
  mp4AudioKbps: 64,
  webmAudioKbps: 64
};

function isSupportedVideoFile(filePath) {
  return ACCEPTED_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

async function listInputVideos(selection) {
  if (!selection || !selection.type) {
    return [];
  }

  if (selection.type === "files") {
    return Array.isArray(selection.paths)
      ? selection.paths.filter(isSupportedVideoFile)
      : [];
  }

  if (!selection.path) {
    return [];
  }

  if (selection.type === "file") {
    return isSupportedVideoFile(selection.path) ? [selection.path] : [];
  }

  if (selection.type !== "folder") {
    return [];
  }

  const entries = await fs.readdir(selection.path, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(selection.path, entry.name))
    .filter(isSupportedVideoFile)
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

function outputDirForSelection(selection) {
  if (selection.type === "folder") {
    return path.join(selection.path, EXPORT_OUTPUT_DIR);
  }

  if (selection.type === "files") {
    return Array.isArray(selection.paths) && selection.paths.length > 0
      ? path.join(path.dirname(selection.paths[0]), EXPORT_OUTPUT_DIR)
      : null;
  }

  return path.join(path.dirname(selection.path), EXPORT_OUTPUT_DIR);
}

function evenScaleExpression(value) {
  return `trunc(${value}/2)*2`;
}

function videoFilter({ width, height, resizeBy }) {
  const scale = resizeBy === "height"
    ? `scale=-2:${evenScaleExpression(height)}`
    : `scale=${evenScaleExpression(width)}:-2`;

  return [scale, "setsar=1"].join(",");
}

function mp4AudioArgs(settings) {
  if (settings.stripAudio) {
    return ["-an"];
  }

  return ["-c:a", "aac", "-b:a", `${settings.mp4AudioKbps}k`];
}

function webmAudioArgs(settings) {
  if (settings.stripAudio) {
    return ["-an"];
  }

  return ["-c:a", "libopus", "-b:a", `${settings.webmAudioKbps}k`];
}

function compressionCrfForKind(kind, settings = AGGRESSIVE_COMPRESSION) {
  if (kind === "mp4") {
    return settings.mp4Crf;
  }

  if (kind === "webm") {
    return settings.webmCrf;
  }

  return null;
}

function estimateOutputSizeBytes({
  durationSeconds,
  width,
  height,
  kind,
  settings = AGGRESSIVE_COMPRESSION
}) {
  const model = SIZE_ESTIMATE_MODEL[kind];
  const crf = compressionCrfForKind(kind, settings);

  if (!model || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || !crf) {
    return null;
  }

  const megapixels = (width * height) / 1_000_000;
  const crfMultiplier = Math.pow(2, (model.referenceCrf - crf) / 6);
  const videoKbps = Math.max(
    model.minimumKbps,
    model.referenceKbpsPerMegapixel * megapixels * crfMultiplier
  );
  const videoBytes = (videoKbps * 1000 * durationSeconds) / 8;
  const audioKbps = settings.stripAudio ? 0 : settings[`${kind}AudioKbps`];
  const audioBytes = ((Number.isFinite(audioKbps) ? audioKbps : 0) * 1000 * durationSeconds) / 8;

  return Math.round((videoBytes + audioBytes + model.overheadBytes) * 1.02);
}

function recommendedCompressionForTarget({
  actualSizeBytes,
  kind,
  currentCrf = compressionCrfForKind(kind),
  targetBytes = OUTPUT_TARGET_BYTES
}) {
  const model = SIZE_ESTIMATE_MODEL[kind];

  if (!model || !Number.isFinite(actualSizeBytes) || actualSizeBytes <= targetBytes) {
    return null;
  }

  const oversizeRatio = actualSizeBytes / targetBytes;
  const crfIncrease = Math.ceil(Math.log2(oversizeRatio) * 6) + 2;
  const recommendedCrf = Math.min(model.maxCrf, currentCrf + crfIncrease);

  return {
    kind,
    targetBytes,
    actualSizeBytes,
    currentCrf,
    recommendedCrf,
    reachedCodecLimit: recommendedCrf >= model.maxCrf,
    shorterClipRecommended: recommendedCrf >= model.maxCrf || oversizeRatio >= 2.5
  };
}

function buildMp4Args({
  inputPath,
  outputPath,
  width,
  height,
  resizeBy = "width",
  settings = AGGRESSIVE_COMPRESSION
}) {
  return [
    "-y",
    "-i",
    inputPath,
    "-vf",
    videoFilter({ width, height, resizeBy }),
    "-c:v",
    "libx264",
    "-preset",
    settings.mp4Preset,
    "-crf",
    String(settings.mp4Crf),
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    ...mp4AudioArgs(settings),
    outputPath
  ];
}

function buildMp4ArgsForCrf({ inputPath, outputPath, unit, crf }) {
  return buildMp4Args({
    inputPath,
    outputPath,
    width: unit.width,
    height: unit.height,
    resizeBy: unit.resizeBy,
    settings: {
      ...AGGRESSIVE_COMPRESSION,
      mp4Crf: crf
    }
  });
}

function buildWebmArgs({
  inputPath,
  outputPath,
  width,
  height,
  resizeBy = "width",
  settings = AGGRESSIVE_COMPRESSION
}) {
  return [
    "-y",
    "-i",
    inputPath,
    "-vf",
    videoFilter({ width, height, resizeBy }),
    "-c:v",
    "libvpx-vp9",
    "-b:v",
    "0",
    "-crf",
    String(settings.webmCrf),
    "-row-mt",
    "1",
    ...webmAudioArgs(settings),
    outputPath
  ];
}

function buildWebmArgsForCrf({ inputPath, outputPath, unit, crf }) {
  return buildWebmArgs({
    inputPath,
    outputPath,
    width: unit.width,
    height: unit.height,
    resizeBy: unit.resizeBy,
    settings: {
      ...AGGRESSIVE_COMPRESSION,
      webmCrf: crf
    }
  });
}

function buildPosterArgs({ inputPath, outputPath, width, height, resizeBy = "width", timestampSeconds }) {
  return [
    "-y",
    "-ss",
    String(timestampSeconds),
    "-i",
    inputPath,
    "-vf",
    videoFilter({ width, height, resizeBy }),
    "-frames:v",
    "1",
    "-q:v",
    "2",
    outputPath
  ];
}

function getAdUnitsByKeys(unitKeys) {
  const requestedKeys = Array.isArray(unitKeys) ? unitKeys : DEFAULT_AD_UNIT_KEYS;
  const requested = new Set(requestedKeys);
  return AD_UNITS.filter((unit) => requested.has(unit.key));
}

function buildExportPlan(inputPath, outputDir, unitKeys) {
  const name = path.basename(inputPath, path.extname(inputPath));
  const jobs = [];
  const units = getAdUnitsByKeys(unitKeys);

  for (const unit of units) {
    const mp4Output = path.join(outputDir, `${name}-${unit.key}-${unit.width}x${unit.height}.mp4`);
    jobs.push({
      kind: "mp4",
      label: `${unit.label} MP4`,
      unit,
      targetBytes: OUTPUT_TARGET_BYTES,
      currentCrf: AGGRESSIVE_COMPRESSION.mp4Crf,
      inputPath,
      outputPath: mp4Output,
      args: buildMp4Args({
        inputPath,
        outputPath: mp4Output,
        width: unit.width,
        height: unit.height,
        resizeBy: unit.resizeBy
      })
    });

    const webmOutput = path.join(outputDir, `${name}-${unit.key}-${unit.width}x${unit.height}.webm`);
    jobs.push({
      kind: "webm",
      label: `${unit.label} WebM`,
      unit,
      targetBytes: OUTPUT_TARGET_BYTES,
      currentCrf: AGGRESSIVE_COMPRESSION.webmCrf,
      inputPath,
      outputPath: webmOutput,
      args: buildWebmArgs({
        inputPath,
        outputPath: webmOutput,
        width: unit.width,
        height: unit.height,
        resizeBy: unit.resizeBy
      })
    });

    const posterOutput = path.join(outputDir, `${name}-${unit.key}-${unit.width}x${unit.height}-poster.jpg`);
    jobs.push({
      kind: "poster",
      label: `${unit.label} poster JPG`,
      unit,
      inputPath,
      outputPath: posterOutput,
      args: buildPosterArgs({
        inputPath,
        outputPath: posterOutput,
        width: unit.width,
        height: unit.height,
        resizeBy: unit.resizeBy,
        timestampSeconds: 0
      }),
      fallbackArgs: buildPosterArgs({
        inputPath,
        outputPath: posterOutput,
        width: unit.width,
        height: unit.height,
        resizeBy: unit.resizeBy,
        timestampSeconds: 0
      })
    });
  }

  return jobs;
}

function buildEstimatedExportItems(inputPath, unitKeys, durationSeconds) {
  const units = getAdUnitsByKeys(unitKeys);
  const name = path.basename(inputPath, path.extname(inputPath));
  const items = [];

  for (const unit of units) {
    for (const kind of ["mp4", "webm"]) {
      items.push({
        kind,
        label: `${unit.label} ${kind === "mp4" ? "MP4" : "WebM"}`,
        fileName: `${name}-${unit.key}-${unit.width}x${unit.height}.${kind}`,
        unit,
        currentCrf: compressionCrfForKind(kind),
        targetBytes: OUTPUT_TARGET_BYTES,
        estimatedSizeBytes: estimateOutputSizeBytes({
          durationSeconds,
          width: unit.width,
          height: unit.height,
          kind
        })
      });
    }
  }

  return items;
}

module.exports = {
  ACCEPTED_EXTENSIONS,
  AD_UNITS,
  AGGRESSIVE_COMPRESSION,
  DEFAULT_AD_UNIT_KEYS,
  OUTPUT_TARGET_BYTES,
  buildExportPlan,
  buildEstimatedExportItems,
  buildMp4ArgsForCrf,
  buildMp4Args,
  buildPosterArgs,
  buildWebmArgsForCrf,
  buildWebmArgs,
  getAdUnitsByKeys,
  estimateOutputSizeBytes,
  isSupportedVideoFile,
  listInputVideos,
  outputDirForSelection,
  recommendedCompressionForTarget,
  videoFilter
};
