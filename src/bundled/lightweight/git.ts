import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readlink } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { Declaration } from "./questionnaire.ts";

const exec = promisify(execFile);
export interface Change { path: string; operation: string; destination?: string }
interface Observation extends Change { index: string; mode: string }
export interface Baseline { tree: string; dirty: { path: string; hash: string }[] }
export interface Discrepancy extends Change { discrepancy: string }

async function status(tree: string): Promise<Observation[]> {
  const { stdout } = await exec("git", ["status", "--porcelain=v2", "-z", "--untracked-files=all"], { cwd: tree });
  const fields = stdout.split("\0");
  const rows: Observation[] = [];
  for (let i = 0; i < fields.length - 1; i++) {
    const record = fields[i];
    if (record.startsWith("? ")) {
      rows.push({ path: record.slice(2), operation: "create", mode: "", index: "?" });
      continue;
    }
    const kind = record[0];
    const count = kind === "2" ? 9 : kind === "u" ? 10 : 8;
    const header = record.split(" ", count);
    const path = record.slice(header.join(" ").length + 1);
    const xy = header[1];
    const mode = header[kind === "u" ? 6 : 5];
    const index = header.join(" ");
    if (kind === "2") {
      const from = fields[++i];
      if (xy.includes("R")) rows.push({ path: from, destination: path, operation: "rename", index, mode });
      else rows.push({ path, operation: "create", index, mode });
    } else rows.push({ path, operation: xy.includes("D") ? "delete" : xy.includes("A") ? "create" : "modify", index, mode });
  }
  return rows;
}

async function fingerprint(tree: string, change: Observation) {
  const hash = createHash("sha256").update(change.index);
  const path = join(tree, change.destination ?? change.path);
  if (change.mode !== "000000" && change.mode !== "160000") {
    hash.update(change.mode === "120000" ? await readlink(path) : await readFile(path));
  }
  return hash.digest("hex");
}

export async function baseline(tree: string): Promise<Baseline> {
  const dirty: Baseline["dirty"] = [];
  for (const change of await status(tree)) {
    dirty.push({ path: change.destination ?? change.path, hash: await fingerprint(tree, change) });
  }
  return { tree, dirty };
}

export async function observe(base: Baseline, files: Declaration[]): Promise<Discrepancy[]> {
  const { tree } = base;
  const changes = await status(tree);
  const present = new Set(changes.map(c => c.destination ?? c.path));
  base.dirty = base.dirty.filter(item => present.has(item.path));
  const tracked = new Map(base.dirty.map(item => [item.path, item.hash]));
  const normalize = (path: string) => relative(tree, resolve(tree, path)).split(sep).join("/");
  const allowed = files.filter(f => f.status === "JUSTIFIED").map(f => ({
    path: normalize(f.path), operation: f.operation, destination: f.destination && normalize(f.destination),
  }));
  const deviations: Discrepancy[] = [];
  for (const change of changes) {
    const { path, operation, destination } = change;
    const old = tracked.get(destination ?? path);
    if (old && old === await fingerprint(tree, change)) continue;
    const matches = allowed.filter(f => f.path === path);
    if (matches.some(f => f.operation === operation && f.destination === destination)) continue;
    const discrepancy = matches.length ? `Approved: ${matches.map(f => f.operation + (f.destination ? ` → ${f.destination}` : "")).join(", ")}` : "Undeclared path";
    deviations.push({ path, operation, destination, discrepancy });
  }
  return deviations;
}
