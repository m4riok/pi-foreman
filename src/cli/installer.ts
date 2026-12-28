import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { appendFile, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Only the explicit Install CLI action writes a launcher or changes the user's PATH. */
export class CliInstaller {
  private readonly bin: string;
  private readonly launcher: string;
  private readonly wrapper: string;

  constructor(home: string) {
    this.bin = join(home, "bin");
    const entry = fileURLToPath(new URL("./foreman.mjs", import.meta.url));
    const windows = process.platform === "win32";
    this.launcher = join(this.bin, windows ? "foreman.cmd" : "foreman");
    this.wrapper = windows ? `@echo off\r\nnode "${entry}" %*\r\n` : `#!/bin/sh\nexec node ${this.quote(entry)} "$@"\n`;
  }

  async installed() {
    try {
      const current = await readFile(this.launcher);
      return hash("sha256", current) === hash("sha256", this.wrapper);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }

  async install() {
    const nodeAvailable = await run("node", ["--version"]).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    });
    await mkdir(this.bin, { recursive: true });
    await writeFile(this.launcher, this.wrapper);
    if (process.platform === "win32") await this.windows();
    else await this.unix();
    return nodeAvailable;
  }

  private async unix() {
    await chmod(this.launcher, 0o755);
    const profile = join(homedir(), process.platform === "darwin" ? ".zshrc" : ".bashrc");
    const line = `export PATH=${this.quote(this.bin)}:"$PATH"`;
    const current = await readFile(profile, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    if (!current.split("\n").includes(line)) await appendFile(profile, `\n${line}\n`);
  }

  private quote(value: string) { return "'" + value.replaceAll("'", "'\\''") + "'"; }

  private async windows() {
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      $path = [Environment]::GetEnvironmentVariable('Path', 'User')
      if (($path -split ';') -notcontains $env:FOREMAN_BIN) {
        [Environment]::SetEnvironmentVariable('Path', ($env:FOREMAN_BIN + ';' + $path), 'User')
      }`], { env: { ...process.env, FOREMAN_BIN: this.bin } });
  }
}
