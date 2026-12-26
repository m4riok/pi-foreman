import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RecordId, type Surreal } from "surrealdb";
import type { Checkout } from "./checkout.ts";

export class ProjectIdentity {
  private readonly marker: string;
  private readonly remote?: RecordId;

  constructor(checkout: Checkout) {
    this.marker = join(checkout.root, ".pi", "foreman-id");
    if (checkout.remote) this.remote = new RecordId("project_remote", checkout.remote);
  }

  private async identify(db: Surreal) {
    const token = await this.readMarker();
    const local = token && await this.lookup(db, new RecordId("project_marker", token));
    const origin = this.remote && await this.lookup(db, this.remote);
    if (local && origin && local !== origin) {
      throw new Error(`Git origin and ${this.marker} identify different Foreman projects`);
    }
    return { token, local, origin, project: origin ?? local ?? token };
  }

  async existing(db: Surreal) { return (await this.identify(db)).project; }

  async resolve(db: Surreal) {
    const { token, local, origin, project = randomUUID() } = await this.identify(db);
    if (!token) await this.writeMarker(project);
    const registrations = [];
    if (token ? !local : !origin) registrations.push("CREATE $marker SET project = $project;");
    if (this.remote && !origin) registrations.push("CREATE $remote SET project = $project;");
    if (registrations.length) {
      await db.query(`BEGIN TRANSACTION; ${registrations.join("\n")} COMMIT TRANSACTION;`, {
        marker: new RecordId("project_marker", token ?? project), remote: this.remote, project,
      });
    }
    return project;
  }

  private async lookup(db: Surreal, key: RecordId) {
    const [project] = await db.query<[string | undefined]>("SELECT VALUE project FROM ONLY $key", { key });
    return project;
  }

  private async readMarker() {
    const text = await readFile(this.marker, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (text === undefined) return;
    const token = text.trim().toLowerCase();
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(token)) {
      throw new Error(`Invalid Foreman project ID in ${this.marker}`);
    }
    return token;
  }

  private async writeMarker(project: string) {
    await mkdir(dirname(this.marker), { recursive: true });
    await writeFile(this.marker, project + "\n", { mode: 0o600, flag: "wx" });
  }
}
