import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PackageSource } from "../storage/package-sources.ts";

/** Each download has its own checkout or npm prefix and its own dependencies. */
export class Download {
  private readonly source: PackageSource;

  constructor(source: PackageSource) { this.source = source; }

  async install() {
    const { directory, kind, name } = this.source;
    await mkdir(directory, { recursive: true });
    if (kind === "npm") return this.dependencies();
    if ((await readdir(directory)).length) throw new Error(`Git installation directory is not empty: ${directory}`);
    const remote = /^[^@/:\s]+@[^/:\s]+:/.test(name) ? name : `https://${name}`;
    try {
      await this.run("git", ["clone", remote, "."]);
      await this.dependencies();
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  async upgrade() {
    if (this.source.kind === "git") {
      await this.run("git", ["fetch", "origin"]);
      const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD", "@{upstream}"],
        { cwd: this.source.directory });
      const [head, upstream] = stdout.trim().split(/\r?\n/);
      if (head !== upstream) {
        await this.run("git", ["reset", "--hard", upstream]);
        await this.run("git", ["clean", "-fdx"]);
      }
    }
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
