// workers/extractWorker.js
const { parentPort, workerData } = require("worker_threads");
const { spawn } = require("child_process");
const fs = require("fs");

const {
  archivePath,
  extractPath,
  sevenZipBin,
  useBundledRarExtractor,
  rarWasmPath,
  password,
} = workerData;

let child = null;
let canceled = false;
let lastPercent = -1;
let lastActivityMessageAt = 0;

function formatPercent(value) {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return "0%";
  const roundedValue = Math.ceil(Math.min(100, Math.max(0, numericValue)) * 10) / 10;
  return Number.isInteger(roundedValue)
    ? `${roundedValue}%`
    : `${roundedValue.toFixed(1)}%`;
}

function postProgress(percent, text, phase = "extracting") {
  if (typeof percent === "number") {
    const nextPercent = Math.max(0, Math.min(99, Math.floor(percent)));
    if (nextPercent <= lastPercent) return;
    lastPercent = nextPercent;
    parentPort.postMessage({
      type: "progress",
      percent: nextPercent,
      text,
      phase,
    });
    return;
  }

  const now = Date.now();
  if (now - lastActivityMessageAt < 4000) return;
  lastActivityMessageAt = now;
  parentPort.postMessage({ type: "progress", text, phase });
}

function parseSevenZipProgress(chunk) {
  const text = chunk.toString();
  const matches = [...text.matchAll(/(\d{1,3})%/g)];
  if (matches.length > 0) {
    const percent = Number(matches[matches.length - 1][1]);
    if (Number.isFinite(percent)) {
      postProgress(percent, `Extracting... ${formatPercent(Math.min(percent, 99))}`);
    }
    return;
  }

  if (text.trim()) {
    postProgress(undefined, "Extracting archive...", "extracting");
  }
}

function createCanceledError() {
  const err = new Error("Archive extraction canceled");
  err.code = "IMPORT_CANCELED";
  return err;
}

async function extractRarInWorker() {
  const { createExtractorFromFile } = require("node-unrar-js");
  const wasmBinary = fs.readFileSync(rarWasmPath);
  postProgress(0, "Starting bundled RAR extraction...", "starting");

  const extractor = await createExtractorFromFile({
    filepath: archivePath,
    targetPath: extractPath,
    wasmBinary,
    password,
  });
  const headers = [...extractor.getFileList().fileHeaders];
  const totalFiles = headers.filter((header) => !header.flags.directory).length;
  const extracted = extractor.extract();
  let extractedCount = 0;

  // node-unrar-js yields files lazily; iterating can throw on archives with a
  // missing/truncated end-of-archive record even though every file already
  // extracted to disk correctly. Swallow that specific case so the import can
  // continue (matches 7-Zip's behavior of extracting these successfully).
  const isRecoverableRarError = (err) => {
    const msg = String(err?.reason || err?.message || err || "").toUpperCase();
    return (
      msg.includes("ERAR_END_ARCHIVE") ||
      msg.includes("ERAR_EOPEN") ||
      msg.includes("END OF ARCHIVE") ||
      msg.includes("ERAR_UNKNOWN")
    );
  };

  try {
    for (const file of extracted.files) {
      if (canceled) throw createCanceledError();
      if (file.fileHeader.flags.directory) continue;
      extractedCount += 1;
      const percent = totalFiles > 0
        ? Math.min(99, Math.floor((extractedCount / totalFiles) * 100))
        : undefined;
      postProgress(percent, `Extracting RAR... ${extractedCount}/${totalFiles || "?"}`);
    }
  } catch (err) {
    if (err?.code === "IMPORT_CANCELED") throw err;
    // Only tolerate the error if some files actually made it out; otherwise
    // it's a genuine failure and should propagate.
    if (!(extractedCount > 0 && isRecoverableRarError(err))) {
      throw err;
    }
    postProgress(
      undefined,
      "RAR extracted with warnings (incomplete end-of-archive marker)",
      "extracting",
    );
  }

  if (extractedCount === 0) {
    throw new Error("RAR extraction completed but no files were extracted");
  }
}

parentPort.on("message", (message) => {
  if (message !== "cancel") return;
  canceled = true;
  if (child && !child.killed) {
    child.kill();
  }
});

function extractInWorker() {
  return new Promise((resolve, reject) => {
    postProgress(0, "Starting archive extraction...", "starting");

    try {
      child = spawn(
        sevenZipBin,
        ["x", archivePath, `-o${extractPath}`, "-y", "-bb0", "-bsp1", "-sccUTF-8"],
        { windowsHide: true },
      );
    } catch (spawnErr) {
      child = null;
      reject(
        new Error(
          `Failed to launch 7-Zip (${sevenZipBin}): ${
            spawnErr?.message || spawnErr
          }`,
        ),
      );
      return;
    }

    if (!child) {
      reject(new Error(`Failed to launch 7-Zip (${sevenZipBin})`));
      return;
    }

    // #413: 7-Zip prompts through stdin even with -y. Always finish the pipe
    // so an unattended attempt cannot wait forever. Keep secrets out of argv.
    // A non-encrypted file can close the pipe without ever reading it.
    child.stdin.on("error", (err) => {
      if (err.code !== "EPIPE" && err.code !== "EOF") child?.kill();
    });
    child.stdin.end((password ?? "") + "\n");

    let passwordError = false;
    let output = "";
    const collect = (data) => {
      output += data.toString();
      // Preserve the diagnostic even if a long list of files rolls it out.
      if (/wrong password|enter password \(will not be echoed\)|cannot open encrypted archive/i.test(output)) {
        passwordError = true;
      }
      if (output.length > 12000) output = output.slice(-12000);
      parseSevenZipProgress(data);
    };

    // stdout/stderr can be null if the process failed to attach its stdio
    // streams (observed on Windows with certain spawn conditions). Guard so
    // we don't crash with "Cannot read properties of null (reading 'on')".
    if (child.stdout) child.stdout.on("data", collect);
    if (child.stderr) child.stderr.on("data", collect);

    child.on("error", (err) => {
      child = null;
      reject(err);
    });
    child.on("close", (code) => {
      child = null;
      if (canceled) {
        reject(createCanceledError());
        return;
      }

      // Wait for close before asking, so Cancel leaves the archive unlocked.
      if (code !== 0 && passwordError) {
        reject(Object.assign(new Error("Archive password required"), { code: "PASSWORD_REQUIRED" }));
        return;
      }

      // 7-Zip exit codes:
      //   0 = success
      //   1 = warning (non-fatal; e.g. missing end-of-archive marker,
      //       could not open a locked file). Data is still extracted.
      //   2 = fatal error
      //   7 = command-line error, 8 = out of memory, 255 = user stopped
      // Treat code 1 as success-with-warning so recoverable archives (such
      // as RARs reporting "no end of archive found") don't halt the import.
      if (code === 0 || code === 1) {
        parentPort.postMessage({
          type: "progress",
          percent: 100,
          text:
            code === 1
              ? "Extraction complete (with warnings) - 100%"
              : "Extraction complete - 100%",
          phase: "complete",
        });
        resolve();
        return;
      }

      reject(
        new Error(
          `7-Zip extraction failed with exit code ${code}: ${
            output.trim() || "No output"
          }`,
        ),
      );
    });
  });
}

const extraction = useBundledRarExtractor
  ? extractRarInWorker()
  : extractInWorker();

extraction
  .then(() => {
    parentPort.postMessage({
      type: "done",
      success: true,
      finalPath: extractPath,
    });
  })
  .catch((err) => {
    parentPort.postMessage({
      type: "done",
      success: false,
      canceled: err.code === "IMPORT_CANCELED",
      passwordRequired: err.code === "PASSWORD_REQUIRED" ||
        err.reason === "ERAR_MISSING_PASSWORD" || err.reason === "ERAR_BAD_PASSWORD" ||
        // Encrypted RAR4 headers can report a CRC failure for an incorrect key.
        (Boolean(password) && err.reason === "ERAR_BAD_DATA"),
      error: err.message,
    });
  });
