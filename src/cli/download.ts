import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { PackageSource } from "../storage/package-sources.ts";

/** Each download has its own checkout or npm prefix and its own dependencies. */
export class Download {
  private readonly source: PackageSource;

  constructor(source: PackageSource) { this.source = source; }

  async install() {
    const { directory, kind, name } = this.source;
    await mkdir(directory, { recursive: true });
    if (kind === "git") {
      const remote = /^[^@/:\s]+@[^/:\s]+:/.test(name) ? name : `https://${name}`;
      await this.run("git", ["clone", remote, "."]);
    }
    await this.dependencies();
  }

  async upgrade() {
    if (this.source.kind === "git") await this.run("git", ["pull"]);
    await this.dependencies();
  }

  private async dependencies() {
    const { directory, entry, kind, name } = this.source;
    if (kind === "npm" || existsSync(join(directory, "package.json"))) {
      const args = ["install", "--prefix", ".", "--legacy-peer-deps", "--omit=dev", "--no-audit", "--no-fund"];
      if (kind === "npm") args.push(`${name}@latest`);
      await this.run("npm", args);
    }
    await access(entry);
  }

  private run(command: "git" | "npm", args: string[]) {
    // On Windows npm is a batch file. Git is a native executable on all platforms.
    const batch = command === "npm" && process.platform === "win32";
    const child = spawn(batch ? "cmd.exe" : command, batch ? ["/d", "/c", "npm.cmd", ...args] : args,
      { cwd: this.source.directory, stdio: "inherit" });
    return new Promise<void>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`${command} failed for ${this.source.spec} (${signal ?? code})`));
      });
    });
  }
}
