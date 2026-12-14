import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

const requireNative = createRequire(import.meta.url);

async function acquire(fd: number, path: string): Promise<void> {
  if (process.platform !== "linux") {
    const locks: { tryLock(fd: number): boolean } = requireNative("fs-native-extensions");
    while (!locks.tryLock(fd)) await delay(25);
    return;
  }
  // The helper and parent share an open file description. Closing our handle releases it.
  await new Promise<void>((resolve, reject) => {
    const child = spawn("flock", ["--exclusive", "3"], { stdio: ["ignore", "ignore", "pipe", fd] });
    let stderr = "";
    child.stderr!.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    child.once("error", cause => reject(new Error(`Unable to launch flock for ${path}`, { cause })));
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Cannot lock ${path} (${signal ?? code}): ${stderr.trim()}`));
    });
  });
}

export async function withFileLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  // Keep the inode for other waiters. Windows needs read/write access for LockFileEx.
  const file = await open(path, process.platform === "linux" ? "a" : "a+", 0o600);
  try {
    await acquire(file.fd, path);
    return await operation();
  } finally {
    await file.close();
  }
}
