import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { setTimeout as sleep } from "node:timers/promises";

/** The kernel releases the lock when the last descriptor closes. The inode stays in place. */
export class StoreLock {
  private readonly filename: string;

  constructor(directory: string) {
    this.filename = `${directory}.lock`;
  }

  async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const linux = process.platform === "linux";
    const handle = await open(this.filename, linux ? "a" : "a+", 0o600);
    try {
      if (linux) await this.flock(handle.fd);
      else await this.nativeLock(handle.fd);
      return await operation();
    } finally {
      await handle.close();
    }
  }

  private async nativeLock(descriptor: number) {
    const native: { tryLock(fd: number): boolean } = createRequire(import.meta.url)("fs-native-extensions");
    while (!native.tryLock(descriptor)) await sleep(25);
  }

  private async flock(descriptor: number) {
    // Descriptor 3 is inherited from the parent, so the lock survives the helper.
    const child = spawn("flock", ["-x", "3"], { stdio: ["ignore", "ignore", "pipe", descriptor] });
    const diagnostics: string[] = [];
    child.stderr!.setEncoding("utf8").on("data", line => diagnostics.push(line));
    await new Promise<void>((done, fail) => {
      child.once("error", cause => fail(new Error(`Unable to launch flock for ${this.filename}`, { cause })));
      child.once("close", (status, signal) => {
        if (status === 0) done();
        else fail(new Error(`Cannot lock ${this.filename} (${signal ?? status}): ${diagnostics.join("").trim()}`));
      });
    });
  }
}
