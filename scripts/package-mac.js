const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const root = path.resolve(__dirname, "..");
const sourceApp = path.join(root, "node_modules", "electron", "dist", "Electron.app");
const distDir = path.join(root, "dist");
const targetApp = path.join(distDir, "AdWorks Video Compressor.app");
const resourcesApp = path.join(targetApp, "Contents", "Resources", "app");
const resourcesBin = path.join(targetApp, "Contents", "Resources", "bin");
const infoPlist = path.join(targetApp, "Contents", "Info.plist");
const execFileAsync = promisify(execFile);
const packageJson = require(path.join(root, "package.json"));

async function copyAppSource() {
  await fs.mkdir(distDir, { recursive: true });
  const distEntries = await fs.readdir(distDir, { withFileTypes: true });

  await Promise.all(
    distEntries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".app"))
      .map((entry) => fs.rm(path.join(distDir, entry.name), { recursive: true, force: true }))
  );

  await fs.cp(sourceApp, targetApp, {
    recursive: true,
    verbatimSymlinks: true
  });
}

async function copyRuntimeFiles() {
  await fs.rm(resourcesApp, { recursive: true, force: true });
  await fs.rm(resourcesBin, { recursive: true, force: true });
  await fs.mkdir(resourcesApp, { recursive: true });
  await fs.mkdir(resourcesBin, { recursive: true });

  await fs.cp(path.join(root, "src"), path.join(resourcesApp, "src"), {
    recursive: true
  });
  await fs.copyFile(path.join(root, "package.json"), path.join(resourcesApp, "package.json"));

  const ffmpegPath = require("ffmpeg-static");

  await fs.copyFile(ffmpegPath, path.join(resourcesBin, "ffmpeg"));
  await fs.chmod(path.join(resourcesBin, "ffmpeg"), 0o755);

  await fs.copyFile(
    path.join(root, "node_modules", "ffmpeg-static", "ffmpeg.LICENSE"),
    path.join(resourcesBin, "ffmpeg.LICENSE")
  );
  await fs.copyFile(
    path.join(root, "node_modules", "ffmpeg-static", "ffmpeg.README"),
    path.join(resourcesBin, "ffmpeg.README")
  );
}

async function updateInfoPlist() {
  const plistBuddy = "/usr/libexec/PlistBuddy";
  await execFileAsync(plistBuddy, ["-c", "Set :CFBundleName AdWorks Video Compressor", infoPlist]);
  await execFileAsync(plistBuddy, ["-c", "Set :CFBundleDisplayName AdWorks Video Compressor", infoPlist]);
  await execFileAsync(plistBuddy, [
    "-c",
    "Set :CFBundleIdentifier uk.co.bbcstoryworks.adworks-video-compressor",
    infoPlist
  ]);
  await execFileAsync(plistBuddy, [
    "-c",
    `Set :CFBundleShortVersionString ${packageJson.version}`,
    infoPlist
  ]);
  await execFileAsync(plistBuddy, ["-c", `Set :CFBundleVersion ${packageJson.version}`, infoPlist]);
}

async function clearExtendedAttributes() {
  await execFileAsync("xattr", ["-cr", targetApp]);
}

async function signApp() {
  await execFileAsync("codesign", ["--force", "--deep", "--sign", "-", targetApp]);
}

async function verifyApp() {
  await execFileAsync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", targetApp]);
}

async function main() {
  await copyAppSource();
  await copyRuntimeFiles();
  await updateInfoPlist();
  await clearExtendedAttributes();
  await signApp();
  await verifyApp();

  console.log(`Created ${targetApp}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
