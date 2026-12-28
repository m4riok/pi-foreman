import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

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
    this.directory = join(home, "packages", encodeURIComponent(spec));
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

  static async load(home: string) {
    const path = join(home, "packages", "sources.json");
    const data = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    });
    return new PackageSources(home, path, JSON.parse(data));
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
