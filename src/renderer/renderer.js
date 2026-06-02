const defaultUnitKeys = ["mpu", "hpu", "billboard", "interscroller"];

const state = {
  selection: null,
  videos: [],
  sources: [],
  outputDir: null,
  adUnits: [],
  selectedUnitKeys: new Set(defaultUnitKeys),
  running: false,
  lastOversizedOutputs: [],
  toolsOk: false,
  dragDepth: 0
};

const elements = {
  toolStatus: document.querySelector("#toolStatus"),
  dropZone: document.querySelector("#dropZone"),
  selectFileButton: document.querySelector("#selectFileButton"),
  selectFolderButton: document.querySelector("#selectFolderButton"),
  selectionText: document.querySelector("#selectionText"),
  outputText: document.querySelector("#outputText"),
  unitOptions: document.querySelector("#unitOptions"),
  unitCountLabel: document.querySelector("#unitCountLabel"),
  selectCommonUnitsButton: document.querySelector("#selectCommonUnitsButton"),
  selectAllUnitsButton: document.querySelector("#selectAllUnitsButton"),
  summaryText: document.querySelector("#summaryText"),
  exportActions: document.querySelector("#exportActions"),
  startButton: document.querySelector("#startButton"),
  cancelButton: document.querySelector("#cancelButton"),
  queueList: document.querySelector("#queueList")
};

function fileName(filePath) {
  return filePath.split(/[\\/]/).pop();
}

function formatFileSize(bytes) {
  if (!Number.isFinite(bytes)) {
    return "Unknown";
  }

  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatCrf(kind, value) {
  return `${kind === "mp4" ? "MP4" : "WebM"} CRF ${value}`;
}

function compressorApi() {
  return window.compressor || null;
}

function selectedUnitKeys() {
  return Array.from(state.selectedUnitKeys);
}

function selectedUnits() {
  return state.adUnits.filter((unit) => state.selectedUnitKeys.has(unit.key));
}

function exportCountPerSource() {
  return selectedUnits().length * 3;
}

function setToolStatus(result) {
  state.toolsOk = Boolean(result.ok);
  elements.toolStatus.hidden = result.ok;
  elements.toolStatus.textContent = result.ok ? "" : result.message;

  if (!result.ok) {
    elements.summaryText.textContent = result.message;
  }
}

function renderQueue() {
  elements.queueList.innerHTML = "";

  if (state.videos.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = state.selection
      ? "No .mov or .mp4 files found."
      : "No videos queued.";
    elements.queueList.append(empty);
    return;
  }

  for (const video of state.videos) {
    const source = state.sources.find((item) => item.inputPath === video);
    const item = document.createElement("div");
    item.className = "queue-item";
    item.dataset.path = video;

    const heading = document.createElement("div");
    heading.className = "queue-item__heading";

    const name = document.createElement("strong");
    name.textContent = fileName(video);

    const status = document.createElement("span");
    status.className = "queue-status";
    status.textContent = "Waiting";

    const progress = document.createElement("progress");
    progress.className = "queue-progress";
    progress.max = 1;
    progress.value = 0;

    heading.append(name, status);
    item.append(heading, progress);

    const selectedKeys = new Set(selectedUnitKeys());
    const estimates = source
      ? source.estimates.filter((estimate) => selectedKeys.has(estimate.unit.key))
      : [];

    if (estimates.length > 0) {
      const details = document.createElement("div");
      details.className = "export-estimates";

      for (const estimate of estimates) {
        const row = document.createElement("div");
        row.className = "export-estimate";
        row.dataset.outputName = estimate.fileName;

        const label = document.createElement("span");
        label.textContent = estimate.label;

        const size = document.createElement("span");
        size.className = "export-estimate__size";
        size.textContent = `${formatFileSize(estimate.estimatedSizeBytes)} est.`;

        row.append(label, size);
        details.append(row);
      }

      item.append(details);
    }

    elements.queueList.append(item);
  }
}

function updateControls() {
  const canStart = state.toolsOk
    && state.videos.length > 0
    && state.selectedUnitKeys.size > 0
    && !state.running;
  elements.startButton.disabled = !canStart;
  elements.startButton.hidden = state.running;
  elements.cancelButton.disabled = !state.running;
  elements.cancelButton.hidden = !state.running;
  elements.exportActions.hidden = false;
  elements.selectFileButton.disabled = state.running;
  elements.selectFolderButton.disabled = state.running;
  elements.selectCommonUnitsButton.disabled = state.running;
  elements.selectAllUnitsButton.disabled = state.running;
  for (const input of elements.unitOptions.querySelectorAll("input")) {
    input.disabled = state.running;
  }
}

function selectionLabel(selection) {
  if (selection.type === "folder") {
    return selection.path;
  }

  if (selection.type === "files") {
    return `${selection.paths.length} files selected`;
  }

  return fileName(selection.path);
}

async function loadSelection(selection) {
  if (!selection) {
    return;
  }

  const api = compressorApi();
  if (!api) {
    return;
  }

  state.selection = selection;
  const preview = await api.previewInputs(selection);
  state.videos = preview.videos;
  state.sources = preview.sources || [];
  state.outputDir = preview.outputDir;

  elements.selectionText.textContent = selectionLabel(selection);
  elements.outputText.textContent = state.outputDir
    ? `Output: ${state.outputDir}`
    : "";
  updateSummary();

  renderQueue();
  updateControls();
}

function updateSummary() {
  const sourceCount = state.videos.length;
  const unitCount = selectedUnits().length;
  const exportsPerSource = exportCountPerSource();
  const sourceLabel = `${sourceCount} source video${sourceCount === 1 ? "" : "s"}`;
  const unitLabel = `${unitCount} AdWorks unit${unitCount === 1 ? "" : "s"}`;

  elements.unitCountLabel.textContent = `${unitCount} selected`;

  if (unitCount === 0) {
    elements.summaryText.textContent = "Select at least one AdWorks unit before starting compression.";
    return;
  }

  if (sourceCount === 0) {
    elements.summaryText.textContent = `${unitLabel} selected. Each source exports ${exportsPerSource} files: MP4, WebM, and poster JPG per unit.`;
    return;
  }

  elements.summaryText.textContent = `${sourceLabel} queued for ${unitLabel}. Each source exports ${exportsPerSource} files: MP4, WebM, and poster JPG per unit.`;
}

function renderAdUnits() {
  elements.unitOptions.innerHTML = "";

  for (const unit of state.adUnits) {
    const label = document.createElement("label");
    label.className = "unit-option";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = unit.key;
    input.checked = state.selectedUnitKeys.has(unit.key);
    input.addEventListener("change", () => {
      if (input.checked) {
        state.selectedUnitKeys.add(unit.key);
      } else {
        state.selectedUnitKeys.delete(unit.key);
      }

      updateSummary();
      renderQueue();
      updateControls();
    });

    const text = document.createElement("span");
    text.className = "unit-option__text";

    const name = document.createElement("strong");
    name.textContent = unit.label;

    const size = document.createElement("span");
    size.className = "muted";
    size.textContent = `${unit.width}x${unit.height}`;

    text.append(name, size);
    label.append(input, text);
    elements.unitOptions.append(label);
  }

  updateSummary();
  updateControls();
}

function setSelectedUnits(keys) {
  state.selectedUnitKeys = new Set(keys);
  for (const input of elements.unitOptions.querySelectorAll("input")) {
    input.checked = state.selectedUnitKeys.has(input.value);
  }
  updateSummary();
  renderQueue();
  updateControls();
}

function setDropActive(active) {
  elements.dropZone.classList.toggle("input-panel--dragging", active);
}

function canAcceptDrop(event) {
  return Boolean(
    compressorApi()
      && !state.running
      && event.dataTransfer
      && event.dataTransfer.types
      && Array.from(event.dataTransfer.types).includes("Files")
  );
}

async function loadDroppedItems(event) {
  const api = compressorApi();
  if (!api) {
    return;
  }

  const paths = api.droppedPathsFromFiles(event.dataTransfer.files);
  const result = await api.selectionFromDroppedPaths(paths);

  if (!result.ok) {
    elements.summaryText.textContent = result.message;
    return;
  }

  await loadSelection(result.selection);
}

function findQueueItem(event) {
  const inputPath = event.inputPath || "";
  if (inputPath) {
    for (const item of elements.queueList.querySelectorAll(".queue-item")) {
      if (item.dataset.path === inputPath) {
        return item;
      }
    }
  }

  for (const item of elements.queueList.querySelectorAll(".queue-item")) {
    const name = item.querySelector("strong");
    if (name && name.textContent === event.fileName) {
      return item;
    }
  }

  return null;
}

function updateFileProgress(event, value) {
  const item = findQueueItem(event);
  const progress = item ? item.querySelector(".queue-progress") : null;
  if (!progress) {
    return;
  }

  if (event.totalJobs) {
    progress.max = event.totalJobs;
  }

  progress.value = value;
}

function incrementFileProgress(event) {
  const item = findQueueItem(event);
  const progress = item ? item.querySelector(".queue-progress") : null;
  if (!progress) {
    return;
  }

  progress.value = Math.min(progress.value + 1, progress.max || 1);
}

function updateExportResult(event) {
  if (!event.outputPath || !Number.isFinite(event.actualSizeBytes)) {
    return;
  }

  const item = findQueueItem(event);
  if (!item) {
    return;
  }

  const outputName = fileName(event.outputPath);
  const row = Array.from(item.querySelectorAll("[data-output-name]"))
    .find((element) => element.dataset.outputName === outputName);
  if (!row) {
    return;
  }

  const size = row.querySelector(".export-estimate__size");
  if (!size) {
    return;
  }

  size.textContent = `${formatFileSize(event.actualSizeBytes)} actual`;
  row.classList.toggle("export-estimate--over", Boolean(event.recommendation));
}

function recommendationText(output) {
  const recommendation = output.recommendation;
  const rerun = formatCrf(output.kind, recommendation.recommendedCrf);
  const shorterClip = recommendation.shorterClipRecommended
    ? " If that still cannot hit 1 MB cleanly, swap this for a shorter clip."
    : "";

  return `${output.fileName}: ${formatFileSize(output.actualSizeBytes)}. Rerun this ${output.kind.toUpperCase()} at ${rerun}, or use a shorter source clip.${shorterClip}`;
}

function renderOversizedOutputs(outputs) {
  const old = elements.queueList.querySelector(".run-warning");
  if (old) {
    old.remove();
  }

  if (!Array.isArray(outputs) || outputs.length === 0) {
    state.lastOversizedOutputs = [];
    return;
  }

  state.lastOversizedOutputs = outputs;

  const warning = document.createElement("div");
  warning.className = "run-warning";

  const heading = document.createElement("strong");
  heading.textContent = `${outputs.length} output${outputs.length === 1 ? "" : "s"} exceeded 1 MB`;

  const list = document.createElement("ul");
  for (const output of outputs) {
    const item = document.createElement("li");
    item.textContent = recommendationText(output);
    list.append(item);
  }

  const actions = document.createElement("div");
  actions.className = "run-warning__actions";

  const rerunButton = document.createElement("button");
  rerunButton.type = "button";
  rerunButton.textContent = "Rerun oversized outputs";
  rerunButton.addEventListener("click", async () => {
    const api = compressorApi();
    if (!api || state.running) {
      return;
    }

    state.running = true;
    elements.summaryText.textContent = "Rerunning oversized MP4 and WebM outputs with stronger compression...";
    updateControls();

    const result = await api.rerunOversized(state.lastOversizedOutputs);
    if (!result.ok) {
      state.running = false;
      elements.summaryText.textContent = result.message;
      updateControls();
    }
  });

  actions.append(rerunButton);
  warning.append(heading, list, actions);
  elements.queueList.prepend(warning);
}

function markFile(event, text, stateClass) {
  const item = findQueueItem(event);
  if (!item) {
    return;
  }

  const status = item.querySelector(".queue-status");
  if (!status) {
    return;
  }

  item.classList.remove("queue-item--active", "queue-item--done", "queue-item--error");
  if (stateClass) {
    item.classList.add(stateClass);
  }
  status.textContent = text;
}

function handleEncoderEvent(event) {
  if (event.type === "run-started") {
    renderOversizedOutputs([]);
    for (const progress of elements.queueList.querySelectorAll(".queue-progress")) {
      progress.max = 1;
      progress.value = 0;
    }
    elements.summaryText.textContent = `Writing exports to ${event.outputDir}`;
  }

  if (event.type === "file-started") {
    updateFileProgress(event, 0);
  }

  if (event.type === "job-started") {
    markFile(event, event.label, "queue-item--active");
  }

  if (event.type === "job-finished") {
    incrementFileProgress(event);
    updateExportResult(event);
  }

  if (event.type === "file-finished") {
    updateFileProgress(event, event.totalJobs || 1);
    markFile(event, "Done", "queue-item--done");
  }

  if (event.type === "run-finished") {
    state.running = false;
    const oversizedCount = Array.isArray(event.oversizedOutputs)
      ? event.oversizedOutputs.length
      : 0;
    elements.summaryText.textContent = oversizedCount > 0
      ? `Finished. ${oversizedCount} output${oversizedCount === 1 ? "" : "s"} exceeded 1 MB. Outputs are in ${event.outputDir}`
      : `Finished. All MP4 and WebM outputs are at or below 1 MB. Outputs are in ${event.outputDir}`;
    renderOversizedOutputs(event.oversizedOutputs);
    updateControls();
  }

  if (event.type === "run-cancelled" || event.type === "run-failed") {
    state.running = false;
    elements.summaryText.textContent = event.message;
    updateControls();
  }
}

async function init() {
  const api = compressorApi();

  if (!api) {
    updateControls();
    return;
  }

  api.onEncoderEvent(handleEncoderEvent);

  state.adUnits = await api.getAdUnits();
  renderAdUnits();

  const tools = await api.checkTools();
  setToolStatus(tools);
  updateControls();

  elements.selectFileButton.addEventListener("click", async () => {
    await loadSelection(await api.selectFile());
  });

  elements.selectFolderButton.addEventListener("click", async () => {
    await loadSelection(await api.selectFolder());
  });

  elements.selectCommonUnitsButton.addEventListener("click", () => {
    setSelectedUnits(defaultUnitKeys);
  });

  elements.selectAllUnitsButton.addEventListener("click", () => {
    setSelectedUnits(state.adUnits.map((unit) => unit.key));
  });

  elements.dropZone.addEventListener("dragenter", (event) => {
    if (!canAcceptDrop(event)) {
      return;
    }

    event.preventDefault();
    state.dragDepth += 1;
    setDropActive(true);
  });

  elements.dropZone.addEventListener("dragover", (event) => {
    if (!canAcceptDrop(event)) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  });

  elements.dropZone.addEventListener("dragleave", (event) => {
    if (!canAcceptDrop(event)) {
      return;
    }

    event.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    setDropActive(state.dragDepth > 0);
  });

  elements.dropZone.addEventListener("drop", async (event) => {
    if (!canAcceptDrop(event)) {
      return;
    }

    event.preventDefault();
    state.dragDepth = 0;
    setDropActive(false);
    await loadDroppedItems(event);
  });

  window.addEventListener("dragover", (event) => {
    if (!canAcceptDrop(event)) {
      return;
    }

    event.preventDefault();
  });

  window.addEventListener("drop", (event) => {
    if (!canAcceptDrop(event) || elements.dropZone.contains(event.target)) {
      return;
    }

    event.preventDefault();
    state.dragDepth = 0;
    setDropActive(false);
  });

  elements.startButton.addEventListener("click", async () => {
    state.running = true;
    renderQueue();
    updateControls();

    const result = await api.start({
      selection: state.selection,
      unitKeys: selectedUnitKeys()
    });

    if (!result.ok) {
      state.running = false;
      elements.summaryText.textContent = result.message;
      updateControls();
    }
  });

  elements.cancelButton.addEventListener("click", async () => {
    elements.summaryText.textContent = "Cancelling current ffmpeg process...";
    await api.cancel();
  });
}

init().catch((error) => {
  elements.summaryText.textContent = `App failed to start. ${error.message}`;
});
