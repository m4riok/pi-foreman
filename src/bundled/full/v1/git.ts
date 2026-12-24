import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Declaration } from "./artifacts/questionnaire.ts";

export interface Change { path: string; operation: string; destination?: string }
export interface Discrepancy extends Change { discrepancy: string }
export interface Baseline {
  tree: string;
  dirty: { path: string; hash: string }[];
  observed: Record<string, string>;
}

/** A porcelain v2 entry includes index information, and for renames a second NUL-delimited path. */
class Entry {
  readonly change: Change;
  private readonly mode: string;
  private readonly index: string;

  constructor(row: string, original?: string) {
    if (row.startsWith("? ")) {
      this.change = { operation: "create", path: row.slice(2) };
      this.index = "?";
      this.mode = "";
      return;
    }
    const headerSize = row[0] === "u" ? 10 : row[0] === "2" ? 9 : 8;
    const columns = row.split(" ", headerSize);
    this.index = columns.join(" ");
    this.mode = columns[row[0] === "u" ? 6 : 5];
    const path = row.slice(this.index.length + 1);
    const status = columns[1];
    if (original !== undefined) {
      this.change = status.includes("R") ? { operation: "rename", path: original, destination: path } : { path, operation: "create" };
    } else {
      this.change = { path, operation: status.includes("D") ? "delete" : status.includes("A") ? "create" : "modify" };
    }
  }

  get name() { return this.change.destination ?? this.change.path; }

  async fingerprint(tree: string) {
    const digest = createHash("sha256").update(this.index);
    const file = join(tree, this.name);
    switch (this.mode) {
      case "000000": case "160000": break;
      case "120000": digest.update(await readlink(file)); break;
      default: digest.update(await readFile(file));
    }
    return digest.digest("hex");
  }
}

class Coverage {
  readonly expected: (Change & { id: string; hash: string })[] = [];
  readonly deviations: Discrepancy[] = [];
  private readonly matched = new Set<string>();

  constructor(tree: string, declarations: Declaration[]) {
    for (const file of declarations) {
      if (file.status !== "EXAMINED") continue;
      const { id, path, operation, destination, change, links } = file;
      const contributions = links.map(link => [link.decision_id, link.contribution]);
      const signature = JSON.stringify([operation, path, destination, change, contributions]);
      this.expected.push({
        id, operation, path: this.path(tree, path), destination: destination && this.path(tree, destination),
        hash: createHash("sha256").update(signature).digest("hex"),
      });
    }
  }

  private path(tree: string, file: string) { return relative(tree, resolve(tree, file)).split(sep).join("/"); }

  check(change: Change) {
    const candidates = this.expected.filter(f => f.path === change.path);
    const matches = candidates.filter(f => f.operation === change.operation && f.destination === change.destination);
    if (matches.length) {
      matches.forEach(f => this.matched.add(f.id));
      return;
    }
    const approved = candidates.map(f => [f.operation, f.destination].filter(Boolean).join(" → "));
    const { path, operation, destination } = change;
    this.deviations.push({ path, operation, destination, discrepancy: approved.length ? "Approved: " + approved.join(", ") : "Undeclared path" });
  }

  update(base: Baseline) {
    const missing: (Change & { id: string })[] = [];
    const previous = base.observed;
    base.observed = {};
    for (const { hash, ...file } of this.expected) {
      if (previous[file.id] === hash || this.matched.has(file.id)) base.observed[file.id] = hash;
      else missing.push(file);
    }
    return { missing, deviations: this.deviations };
  }
}

export class Worktree {
  private readonly tree: string;
  constructor(tree: string) { this.tree = tree; }

  private async entries() {
    const git = promisify(execFile);
    const { stdout } = await git("git", ["status", "--porcelain=v2", "-z", "--untracked-files=all"], { cwd: this.tree });
    const entries: Entry[] = [];
    const rows = stdout.split("\0").values();
    for (const row of rows) {
      if (row) entries.push(new Entry(row, row.startsWith("2 ") ? rows.next().value : undefined));
    }
    return entries;
  }

  async baseline(): Promise<Baseline> {
    const base: Baseline = { tree: this.tree, dirty: [], observed: {} };
    for (const entry of await this.entries()) {
      base.dirty.push({ path: entry.name, hash: await entry.fingerprint(this.tree) });
    }
    return base;
  }

  async inspect(base: Baseline, declarations: Declaration[]) {
    const coverage = new Coverage(this.tree, declarations);
    const tracked = new Map(base.dirty.map(item => [item.path, item.hash]));
    const entries = await this.entries();
    const present = new Set<string>();
    for (const entry of entries) {
      present.add(entry.name);
      if (tracked.has(entry.name) && tracked.get(entry.name) === await entry.fingerprint(this.tree)) continue;
      coverage.check(entry.change);
    }
    base.dirty = base.dirty.filter(item => present.has(item.path));
    return coverage.update(base);
  }
}
