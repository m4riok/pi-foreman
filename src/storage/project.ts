import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RecordId, type Surreal } from "surrealdb";

const exec = promisify(execFile);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Location { root: string; tree?: string; origin?: string }

export async function locate(cwd: string): Promise<Location> {
  const folder = await realpath(cwd);
  const git = (...args: string[]) => exec("git", args, { cwd: folder, env: { ...process.env, LC_ALL: "C" } });
  let list: string;
  try {
    list = (await git("worktree", "list", "--porcelain", "-z")).stdout;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT" || failure.stderr?.startsWith("fatal: not a git repository")) return { root: folder };
    throw error;
  }
  // Use the main checkout for shared identity but observe the current worktree.
  const first = list.split("\0", 1)[0];
  if (!first.startsWith("worktree ")) throw new Error(`Missing main Git worktree for ${cwd}`);
  const root = await realpath(first.slice("worktree ".length));
  const tree = await realpath((await git("rev-parse", "--show-toplevel")).stdout.replace(/\r?\n$/, ""));
  try {
    const origin = (await git("config", "--get", "remote.origin.url")).stdout.trim();
    return { root, tree, origin };
  } catch (error) {
    const failure = error as { code?: number; stderr?: string };
    if (failure.code === 1 && !failure.stderr) return { root, tree };
    throw error;
  }
}

function originKey(origin: string, root: string): string {
  const repoPath = (path: string) => path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  let normalized: string;
  if (origin.includes("://")) {
    const url = new URL(origin);
    if (url.protocol === "file:") normalized = `file:${resolve(fileURLToPath(url))}`;
    else {
      const port = url.protocol === "ssh:" && url.port === "22" ? "" : url.port;
      normalized = `remote:${url.hostname.toLowerCase()}${port ? `:${port}` : ""}/${repoPath(url.pathname)}`;
    }
  } else {
    const ssh = origin.match(/^(?:[^@/:]+@)?(\[[^\]]+\]|[^/:]+):(.+)$/);
    normalized = ssh ? `remote:${ssh[1].toLowerCase()}/${repoPath(ssh[2])}` : `file:${resolve(root, origin)}`;
  }
  return createHash("sha256").update(normalized).digest("hex");
}

async function markerAt(path: string): Promise<string | undefined> {
  try {
    const id = (await readFile(path, "utf8")).trim();
    if (!uuid.test(id)) throw new Error(`Invalid Foreman project ID in ${path}`);
    return id.toLowerCase();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Called under the store lock, never during extension discovery. */
export async function resolveProject(db: Surreal, { root, origin }: Location): Promise<string> {
  const markerPath = join(root, ".pi", "foreman-id");
  const marker = await markerAt(markerPath);
  const remote = origin ? new RecordId("project_remote", originKey(origin, root)) : undefined;
  const lookup = async (id: RecordId) => (await db.query<[string | undefined]>(
    "SELECT VALUE project FROM ONLY $id", { id },
  ))[0];
  const byOrigin = remote && await lookup(remote);
  const byMarker = marker && await lookup(new RecordId("project_marker", marker));
  if (byMarker && byOrigin && byMarker !== byOrigin) {
    throw new Error(`Git origin and ${markerPath} identify different Foreman projects`);
  }
  const project = byOrigin ?? byMarker ?? marker ?? randomUUID();
  if (!marker) {
    await mkdir(join(root, ".pi"), { recursive: true });
    await writeFile(markerPath, `${project}\n`, { flag: "wx", mode: 0o600 });
  }
  const registerMarker = marker ? !byMarker : !byOrigin;
  const registerRemote = remote && !byOrigin;
  if (registerMarker || registerRemote) {
    await db.query(`BEGIN TRANSACTION;
      ${registerMarker ? "CREATE $id SET project = $project;" : ""}
      ${registerRemote ? "CREATE $remote SET project = $project;" : ""}
      COMMIT TRANSACTION;`, { id: new RecordId("project_marker", marker ?? project), remote, project });
  }
  return project;
}
