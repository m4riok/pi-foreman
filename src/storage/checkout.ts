import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Worktrees share the main checkout's identity, but observations concern the current tree. */
export class Checkout {
  readonly root: string;
  readonly tree?: string;
  readonly remote?: string;

  private constructor(root: string, tree?: string, origin?: string) {
    this.root = root;
    this.tree = tree;
    if (origin) this.remote = createHash("sha256").update(this.repository(origin)).digest("hex");
  }

  static async locate(directory: string) {
    const cwd = await realpath(directory);
    const git = new Git(cwd);
    const main = await git.main();
    if (!main) return new Checkout(cwd);
    return new Checkout(main, await git.tree(), await git.origin());
  }

  private repository(origin: string) {
    if (origin.includes("://")) {
      const address = new URL(origin);
      if (address.protocol === "file:") return `file:${resolve(fileURLToPath(address))}`;
      const port = address.protocol === "ssh:" && address.port === "22" ? "" : address.port;
      const host = port ? `${address.hostname}:${port}` : address.hostname;
      return this.networkPath(host, address.pathname);
    }
    const scp = /^(?:[^@/:]+@)?(\[[^\]]+\]|[^/:]+):(.+)$/.exec(origin);
    if (scp) return this.networkPath(scp[1], scp[2]);
    return `file:${resolve(this.root, origin)}`;
  }

  private networkPath(host: string, path: string) {
    const name = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
    return `remote:${host.toLowerCase()}/${name}`;
  }
}

class Git {
  private readonly cwd: string;

  constructor(cwd: string) { this.cwd = cwd; }

  private async output(...args: string[]) {
    const { stdout } = await run("git", args, { cwd: this.cwd, env: { ...process.env, LC_ALL: "C" } });
    return stdout;
  }

  async main() {
    let listing: string;
    try {
      listing = await this.output("worktree", "list", "--porcelain", "-z");
    } catch (error) {
      const failure = error as { code?: string; stderr?: string };
      if (failure.code === "ENOENT" || failure.stderr?.startsWith("fatal: not a git repository")) return;
      throw error;
    }
    const root = /^worktree ([^\0]+)/.exec(listing)?.[1];
    if (!root) throw new Error(`Missing main Git worktree for ${this.cwd}`);
    return realpath(root);
  }

  async tree() {
    const path = await this.output("rev-parse", "--show-toplevel");
    return realpath(path.replace(/\r?\n$/, ""));
  }

  async origin() {
    try {
      return (await this.output("config", "--get", "remote.origin.url")).trim();
    } catch (error) {
      const failure = error as { code?: number; stderr?: string };
      if (failure.code !== 1 || failure.stderr) throw error;
      return undefined;
    }
  }
}
