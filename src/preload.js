const { contextBridge, ipcRenderer, webUtils } = require("electron");

let lastDroppedPaths = [];

function pathsFromFiles(files) {
  const paths = [];

  for (const file of Array.from(files || [])) {
    try {
      const filePath = webUtils.getPathForFile(file);
      if (filePath) {
        paths.push(filePath);
      }
    } catch {
      // File objects passed across the context bridge can lose Electron's path metadata.
    }
  }

  return paths;
}

window.addEventListener("drop", (event) => {
  lastDroppedPaths = event.dataTransfer && event.dataTransfer.files
    ? pathsFromFiles(event.dataTransfer.files)
    : [];
}, true);

contextBridge.exposeInMainWorld("compressor", {
  checkTools: () => ipcRenderer.invoke("tools:check"),
  selectFile: () => ipcRenderer.invoke("dialog:select-file"),
  selectFolder: () => ipcRenderer.invoke("dialog:select-folder"),
  droppedPathsFromFiles: (files) => {
    const paths = pathsFromFiles(files);
    return paths.length > 0 ? paths : lastDroppedPaths;
  },
  selectionFromDroppedPaths: (paths) =>
    ipcRenderer.invoke("inputs:selection-from-dropped-paths", paths),
  previewInputs: (selection) => ipcRenderer.invoke("inputs:preview", selection),
  getAdUnits: () => ipcRenderer.invoke("exports:ad-units"),
  start: (options) => ipcRenderer.invoke("encoder:start", options),
  rerunOversized: (outputs) => ipcRenderer.invoke("encoder:rerun-oversized", outputs),
  cancel: () => ipcRenderer.invoke("encoder:cancel"),
  onEncoderEvent: (callback) => {
    const listener = (_, payload) => callback(payload);
    ipcRenderer.on("encoder:event", listener);
    return () => ipcRenderer.removeListener("encoder:event", listener);
  }
});
