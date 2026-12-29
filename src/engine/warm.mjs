import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { workerData } from "node:worker_threads";
import { createJiti } from "jiti";

// Use the discovery loader's cache location, without executing any contribution.
const jiti = createJiti(import.meta.url, { moduleCache: false });

function warm(filename) {
  if (!/\.(?:[mc]?ts|tsx)$/.test(filename) || /\.d\.[mc]?ts$/.test(filename)) return;
  try {
    // jiti hashes the slash-normalized filename used by its import resolver.
    jiti.transform({ filename: filename.replaceAll(sep, "/"), source: readFileSync(filename, "utf8"), ts: true, async: true });
  } catch {
    // Unused files need not compile. Actual imports report errors on the main thread.
  }
}

function scan(directory) {
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, file.name);
    if (file.isFile()) warm(path);
    else if (file.isDirectory() && file.name !== "node_modules" && file.name !== ".git") scan(path);
  }
}

scan(fileURLToPath(new URL("../", import.meta.url)));
for (const directory of workerData.directories) scan(directory);
for (const file of workerData.files) warm(file);
