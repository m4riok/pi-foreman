import { existsSync } from "node:fs";
import { readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Surreal } from "surrealdb";

/** A source identifies a download, not a Foreman release or installation. */
export class PackageSource {
  readonly spec: string;
  readonly kind: "npm" | "git";
  readonly name: string;
  readonly directory: string;
  readonly entry: string;

  constructor(home: string, spec: string) {
    if (/^npm:(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(spec)) this.kind = "npm";
    else if (/^git:[^\s/]+\/.+/.test(spec)) this.kind = "git";
    else throw new Error("Expected npm:package-name, git:host/owner/repository or git:user@host:owner/repository.git");
    this.spec = spec;
    this.name = spec.slice(4);
    this.directory = join(home, "packages", spec.replaceAll(":", "-").replaceAll("/", "+"));
    this.entry = this.kind === "npm"
      ? join(this.directory, "node_modules", this.name, "index.ts")
      : join(this.directory, "index.ts");
  }
}

/** Manual contributions never enter the CLI's source list. */
export class PackageSources {
  private readonly path: string;
  readonly entries: PackageSource[];

  private constructor(home: string, path: string, specs: string[]) {
    this.path = path;
    this.entries = specs.map(spec => new PackageSource(home, spec));
  }

  /** Bundled and manual directories can contain individual files or linked checkouts. */
  static async *local(path: string) {
    const files = await readdir(path, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return [];
      throw cause;
    });
    for (const file of files) {
      const target = join(path, file.name);
      const root = file.isSymbolicLink() ? await realpath(target) : target;
      const directory = file.isSymbolicLink() ? (await stat(root)).isDirectory() : file.isDirectory();
      if (directory) yield { directory: root, entry: join(root, "index.ts") };
      else if (root.endsWith(".ts") && !root.endsWith(".d.ts")) yield { entry: root };
    }
  }

  async installed(db: Surreal) {
    const [specs] = await db.query<[string[]]>("SELECT VALUE source FROM installation WHERE source != NONE");
    const installed = new Set(specs);
    return this.entries.filter(source => installed.has(source.spec));
  }

  static async scanRoots(home: string, managed: PackageSource[]) {
    const directories = managed.map(source => dirname(source.entry));
    const files: string[] = [];
    for await (const { directory, entry } of this.local(join(home, "contributions"))) {
      if (directory) directories.push(directory);
      else files.push(entry);
    }
    return { directories, files };
  }

  static async load(home: string) {
    const path = join(home, "packages", "sources.json");
    const data = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    });
    const sources = new PackageSources(home, path, JSON.parse(data));
    // Older downloads used encoded separators, which Node rejects in module URLs.
    for (const { spec, directory } of sources.entries) {
      const previous = join(home, "packages", encodeURIComponent(spec));
      if (!existsSync(directory) && existsSync(previous)) await rename(previous, directory);
    }
    return sources;
  }

  get(spec: string) {
    const source = this.entries.find(entry => entry.spec === spec);
    if (!source) throw new Error(`Not managed by Foreman CLI: ${spec}`);
    return source;
  }

  async add(source: PackageSource) {
    this.entries.push(source);
    await this.save();
  }

  async remove(source: PackageSource) {
    this.entries.splice(this.entries.indexOf(source), 1);
    await this.save();
  }

  private async save() {
    await writeFile(this.path, JSON.stringify(this.entries.map(source => source.spec), null, 2) + "\n");
  }
}
