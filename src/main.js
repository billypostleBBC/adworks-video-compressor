const { app, BrowserWindow, dialog, ipcMain, Notification } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");

const {
  AD_UNITS,
  buildEstimatedExportItems,
  buildExportPlan,
  buildMp4ArgsForCrf,
  buildWebmArgsForCrf,
  getAdUnitsByKeys,
  listInputVideos,
  outputDirForSelection,
  recommendedCompressionForTarget
} = require("./encoder");
const { createSleepBlocker } = require("./sleep-blocker");
const { checkTools } = require("./tools");

let mainWindow;
let activeRun = null;
const sleepBlocker = createSleepBlocker();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 760,
    minWidth: 820,
    minHeight: 640,
    title: "AdWorks Video Compressor",
    backgroundColor: "#f6f4ef",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
}

function sendEvent(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.send("encoder:event", payload);
}

function showQueueCompleteNotification({ outputDir, totalFiles }) {
  if (!Notification.isSupported()) {
    return;
  }

  const sourceLabel = `${totalFiles} source video${totalFiles === 1 ? "" : "s"}`;
  const notification = new Notification({
    title: "Compression queue complete",
    body: `${sourceLabel} exported to ${outputDir}`
  });

  notification.show();
}

function runFfmpeg(ffmpegPath, args, runState) {
  return new Promise((resolve, reject) => {
    if (runState.cancelRequested) {
      reject(new Error("Run cancelled."));
      return;
    }

    const child = spawn(ffmpegPath, args, {
      windowsHide: true
    });

    runState.currentProcess = child;

    let stderr = "";

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      runState.currentProcess = null;
      reject(error);
    });

    child.on("close", (code, signal) => {
      runState.currentProcess = null;

      if (runState.cancelRequested || signal === "SIGTERM") {
        reject(new Error("Run cancelled."));
        return;
      }

      if (code === 0) {
        resolve();
        return;
      }

      const usefulError = stderr.trim().split("\n").slice(-4).join("\n");
      reject(new Error(usefulError || `ffmpeg exited with code ${code}.`));
    });
  });
}

function parseDurationSeconds(output) {
  const match = output.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/);
  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);

  if (![hours, minutes, seconds].every(Number.isFinite)) {
    return null;
  }

  return (hours * 3600) + (minutes * 60) + seconds;
}

function readVideoDuration(ffmpegPath, inputPath, runState = { cancelRequested: false }) {
  return new Promise((resolve) => {
    if (runState.cancelRequested) {
      resolve(null);
      return;
    }

    const child = spawn(ffmpegPath, ["-hide_banner", "-i", inputPath], {
      windowsHide: true
    });

    let output = "";

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.on("error", () => {
      resolve(null);
    });

    child.on("close", () => {
      resolve(parseDurationSeconds(output));
    });
  });
}

async function buildPreviewForVideos(videos, unitKeys, ffmpegPath, runState) {
  const sources = [];

  for (const inputPath of videos) {
    const durationSeconds = ffmpegPath
      ? await readVideoDuration(ffmpegPath, inputPath, runState)
      : null;

    sources.push({
      inputPath,
      fileName: path.basename(inputPath),
      durationSeconds,
      estimates: buildEstimatedExportItems(inputPath, unitKeys, durationSeconds)
    });
  }

  return sources;
}

async function runJob(ffmpegPath, job, runState) {
  try {
    await runFfmpeg(ffmpegPath, job.args, runState);
  } catch (error) {
    if (job.kind === "poster" && job.fallbackArgs && !runState.cancelRequested) {
      await runFfmpeg(ffmpegPath, job.fallbackArgs, runState);
      return;
    }

    throw error;
  }
}

async function startEncoding(_, { selection, unitKeys }) {
  if (activeRun) {
    return {
      ok: false,
      message: "A compression run is already active."
    };
  }

  const tools = await checkTools();
  if (!tools.ok) {
    return tools;
  }

  const videos = await listInputVideos(selection);
  if (videos.length === 0) {
    return {
      ok: false,
      message: "Choose a .mov or .mp4 file, or a folder containing .mov or .mp4 files."
    };
  }

  const selectedUnits = getAdUnitsByKeys(unitKeys);
  if (selectedUnits.length === 0) {
    return {
      ok: false,
      message: "Select at least one AdWorks unit to export."
    };
  }

  const outputDir = outputDirForSelection(selection);
  await fs.mkdir(outputDir, { recursive: true });

  const runState = {
    cancelRequested: false,
    currentProcess: null,
    outputResults: []
  };
  activeRun = runState;
  sleepBlocker.start();

  const jobsPerFile = selectedUnits.length * 3;
  const totalJobs = videos.length * jobsPerFile;
  let completedJobs = 0;

  sendEvent({
    type: "run-started",
    outputDir,
    totalFiles: videos.length,
    totalJobs
  });

  try {
    for (const inputPath of videos) {
      const fileName = path.basename(inputPath);
      const jobs = buildExportPlan(inputPath, outputDir, selectedUnits.map((unit) => unit.key));

      sendEvent({
        type: "file-started",
        inputPath,
        fileName,
        totalJobs: jobs.length
      });

      for (const job of jobs) {
        if (runState.cancelRequested) {
          throw new Error("Run cancelled.");
        }

        sendEvent({
          type: "job-started",
          inputPath,
          fileName,
          label: job.label,
          outputPath: job.outputPath,
          completedJobs,
          totalJobs
        });

        await runJob(tools.ffmpegPath, job, runState);
        completedJobs += 1;

        let actualSizeBytes = null;
        let recommendation = null;
        if (job.kind === "mp4" || job.kind === "webm") {
          const stats = await fs.stat(job.outputPath);
          actualSizeBytes = stats.size;
          recommendation = recommendedCompressionForTarget({
            actualSizeBytes,
            kind: job.kind,
            currentCrf: job.currentCrf,
            targetBytes: job.targetBytes
          });

          runState.outputResults.push({
            kind: job.kind,
            label: job.label,
            unit: job.unit,
            fileName: path.basename(job.outputPath),
            inputPath,
            sourceFileName: fileName,
            outputPath: job.outputPath,
            actualSizeBytes,
            targetBytes: job.targetBytes,
            recommendation
          });
        }

        sendEvent({
          type: "job-finished",
          inputPath,
          fileName,
          label: job.label,
          outputPath: job.outputPath,
          kind: job.kind,
          actualSizeBytes,
          targetBytes: job.targetBytes || null,
          recommendation,
          completedJobs,
          totalJobs
        });
      }

      sendEvent({
        type: "file-finished",
        inputPath,
        fileName,
        totalJobs: jobs.length
      });
    }

    sendEvent({
      type: "run-finished",
      outputDir,
      totalFiles: videos.length,
      completedJobs,
      totalJobs,
      oversizedOutputs: runState.outputResults.filter((result) => result.recommendation)
    });
    showQueueCompleteNotification({
      outputDir,
      totalFiles: videos.length
    });

    return {
      ok: true,
      outputDir,
      completedJobs,
      totalJobs
    };
  } catch (error) {
    const cancelled = runState.cancelRequested;
    sendEvent({
      type: cancelled ? "run-cancelled" : "run-failed",
      message: cancelled
        ? "Compression cancelled. Completed exports were left in place."
        : `Compression failed. ${error.message}`,
      completedJobs,
      totalJobs
    });

    return {
      ok: false,
      cancelled,
      message: cancelled
        ? "Compression cancelled. Completed exports were left in place."
        : `Compression failed. ${error.message}`
    };
  } finally {
    sleepBlocker.stop();
    activeRun = null;
  }
}

function buildRerunJob(output) {
  if (!output || !output.recommendation || !output.unit) {
    return null;
  }

  const shared = {
    inputPath: output.inputPath,
    outputPath: output.outputPath,
    unit: output.unit,
    crf: output.recommendation.recommendedCrf
  };

  if (output.kind === "mp4") {
    return {
      kind: "mp4",
      label: `${output.label} rerun`,
      inputPath: output.inputPath,
      outputPath: output.outputPath,
      unit: output.unit,
      targetBytes: output.targetBytes,
      currentCrf: output.recommendation.recommendedCrf,
      args: buildMp4ArgsForCrf(shared)
    };
  }

  if (output.kind === "webm") {
    return {
      kind: "webm",
      label: `${output.label} rerun`,
      inputPath: output.inputPath,
      outputPath: output.outputPath,
      unit: output.unit,
      targetBytes: output.targetBytes,
      currentCrf: output.recommendation.recommendedCrf,
      args: buildWebmArgsForCrf(shared)
    };
  }

  return null;
}

async function rerunOversizedOutputs(_, outputs) {
  if (activeRun) {
    return {
      ok: false,
      message: "A compression run is already active."
    };
  }

  const jobs = Array.isArray(outputs)
    ? outputs.map(buildRerunJob).filter(Boolean)
    : [];

  if (jobs.length === 0) {
    return {
      ok: false,
      message: "There are no oversized MP4 or WebM outputs to rerun."
    };
  }

  const tools = await checkTools();
  if (!tools.ok) {
    return tools;
  }

  const runState = {
    cancelRequested: false,
    currentProcess: null,
    outputResults: []
  };
  activeRun = runState;
  sleepBlocker.start();

  let completedJobs = 0;
  const totalJobs = jobs.length;
  const outputDir = path.dirname(jobs[0].outputPath);

  sendEvent({
    type: "run-started",
    outputDir,
    totalFiles: new Set(jobs.map((job) => job.inputPath)).size,
    totalJobs
  });

  try {
    for (const job of jobs) {
      const fileName = path.basename(job.inputPath);

      sendEvent({
        type: "file-started",
        inputPath: job.inputPath,
        fileName,
        totalJobs
      });

      sendEvent({
        type: "job-started",
        inputPath: job.inputPath,
        fileName,
        label: job.label,
        outputPath: job.outputPath,
        completedJobs,
        totalJobs
      });

      await runJob(tools.ffmpegPath, job, runState);
      completedJobs += 1;

      const stats = await fs.stat(job.outputPath);
      const recommendation = recommendedCompressionForTarget({
        actualSizeBytes: stats.size,
        kind: job.kind,
        currentCrf: job.currentCrf,
        targetBytes: job.targetBytes
      });
      const result = {
        kind: job.kind,
        label: job.label,
        unit: job.unit,
        fileName: path.basename(job.outputPath),
        inputPath: job.inputPath,
        sourceFileName: fileName,
        outputPath: job.outputPath,
        actualSizeBytes: stats.size,
        targetBytes: job.targetBytes,
        recommendation
      };
      runState.outputResults.push(result);

      sendEvent({
        type: "job-finished",
        inputPath: job.inputPath,
        fileName,
        label: job.label,
        outputPath: job.outputPath,
        kind: job.kind,
        actualSizeBytes: stats.size,
        targetBytes: job.targetBytes,
        recommendation,
        completedJobs,
        totalJobs
      });

      sendEvent({
        type: "file-finished",
        inputPath: job.inputPath,
        fileName,
        totalJobs
      });
    }

    const oversizedOutputs = runState.outputResults.filter((result) => result.recommendation);
    sendEvent({
      type: "run-finished",
      outputDir,
      totalFiles: new Set(jobs.map((job) => job.inputPath)).size,
      completedJobs,
      totalJobs,
      oversizedOutputs
    });

    return {
      ok: true,
      outputDir,
      completedJobs,
      totalJobs,
      oversizedOutputs
    };
  } catch (error) {
    const cancelled = runState.cancelRequested;
    sendEvent({
      type: cancelled ? "run-cancelled" : "run-failed",
      message: cancelled
        ? "Compression cancelled. Completed exports were left in place."
        : `Compression failed. ${error.message}`,
      completedJobs,
      totalJobs
    });

    return {
      ok: false,
      cancelled,
      message: cancelled
        ? "Compression cancelled. Completed exports were left in place."
        : `Compression failed. ${error.message}`
    };
  } finally {
    sleepBlocker.stop();
    activeRun = null;
  }
}

async function selectionFromDroppedPaths(_, droppedPaths) {
  const paths = Array.isArray(droppedPaths)
    ? droppedPaths.filter((filePath) => typeof filePath === "string" && filePath.trim())
    : [];

  if (paths.length === 0) {
    return {
      ok: false,
      message: "Drop one folder, or one or more .mov or .mp4 files."
    };
  }

  let entries;
  try {
    entries = await Promise.all(
      paths.map(async (filePath) => ({
        path: filePath,
        stats: await fs.stat(filePath)
      }))
    );
  } catch {
    return {
      ok: false,
      message: "Some dropped items could not be read. Drop one folder, or one or more .mov or .mp4 files."
    };
  }
  const folders = entries.filter((entry) => entry.stats.isDirectory());
  const files = entries.filter((entry) => entry.stats.isFile());

  if (folders.length === 1 && files.length === 0) {
    return {
      ok: true,
      selection: {
        type: "folder",
        path: folders[0].path
      }
    };
  }

  if (folders.length > 0) {
    return {
      ok: false,
      message: "Drop one folder at a time, or drop one or more .mov or .mp4 files."
    };
  }

  return {
    ok: true,
    selection: files.length === 1
      ? {
          type: "file",
          path: files[0].path
        }
      : {
          type: "files",
          paths: files.map((entry) => entry.path)
        }
  };
}

ipcMain.handle("tools:check", checkTools);

ipcMain.handle("dialog:select-file", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose video files",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Video files", extensions: ["mov", "mp4"] }]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return result.filePaths.length === 1
    ? {
        type: "file",
        path: result.filePaths[0]
      }
    : {
        type: "files",
        paths: result.filePaths
      };
});

ipcMain.handle("dialog:select-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose a folder of videos",
    properties: ["openDirectory"]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  return {
    type: "folder",
    path: result.filePaths[0]
  };
});

ipcMain.handle("inputs:preview", async (_, selection) => {
  const videos = await listInputVideos(selection);
  const tools = await checkTools();
  return {
    videos,
    outputDir: selection ? outputDirForSelection(selection) : null,
    adUnits: AD_UNITS,
    sources: tools.ok
      ? await buildPreviewForVideos(videos, AD_UNITS.map((unit) => unit.key), tools.ffmpegPath)
      : videos.map((inputPath) => ({
          inputPath,
          fileName: path.basename(inputPath),
          durationSeconds: null,
          estimates: buildEstimatedExportItems(inputPath, AD_UNITS.map((unit) => unit.key), null)
        }))
  };
});

ipcMain.handle("exports:ad-units", async () => AD_UNITS);

ipcMain.handle("inputs:selection-from-dropped-paths", selectionFromDroppedPaths);

ipcMain.handle("encoder:start", startEncoding);
ipcMain.handle("encoder:rerun-oversized", rerunOversizedOutputs);

ipcMain.handle("encoder:cancel", async () => {
  if (!activeRun) {
    return { ok: true };
  }

  activeRun.cancelRequested = true;

  if (activeRun.currentProcess) {
    activeRun.currentProcess.kill("SIGTERM");
  }

  return { ok: true };
});

app.whenReady().then(createWindow);

app.on("before-quit", () => {
  sleepBlocker.stop();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
