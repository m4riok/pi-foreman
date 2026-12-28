import { appendFile, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Context, Logger } from "../engine/contracts.ts";
import { Settings, type LogSettings } from "../settings.ts";
import { StoreLock } from "./lock.ts";

type Destination = "engine" | "general" | "task";

class LogFile {
  private readonly directory: string;
  private readonly destination: Destination;
  private readonly path: string;
  private readonly lock: StoreLock;
  private readonly warn: (message: string) => void;
  private warned = false;
  private pending = Promise.resolve();
  settings = Settings.defaultLogging;

  constructor(directory: string, destination: Destination, warn: (message: string) => void) {
    this.directory = directory;
    this.destination = destination;
    this.path = join(directory, destination + ".log");
    this.lock = new StoreLock(this.path);
    this.warn = warn;
  }

  logger(prefix = ""): Logger {
    return {
      isDebugOn: () => this.settings[this.destination] === "DEBUG",
      log: message => {
        const settings = this.settings;
        if (settings[this.destination] === "OFF") return;
        const time = new Date().toISOString().slice(0, 19).replace("T", " ");
        const line = `${time} ${prefix}${message}\n`;
        this.pending = this.pending.then(() => this.append(line, settings)).catch(error => {
          if (this.warned) return;
          this.warned = true;
          this.warn(`Cannot write ${this.path}: ${String(error)}`);
        });
      },
    };
  }

  flush() { return this.pending; }

  private async append(line: string, settings: Readonly<LogSettings>) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await this.lock.exclusive(async () => {
      const file = await stat(this.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (file?.size && file.size + Buffer.byteLength(line) > settings.maxMiB * 1024 * 1024) {
        await this.rotate(settings.archives);
      }
      await appendFile(this.path, line, { mode: 0o600 });
    });
  }

  private async rotate(keep: number) {
    // Move the oldest archives first, including any above a newly lowered limit.
    const pattern = new RegExp(`^${this.destination}\\.log\\.(\\d+)$`);
    const archives = (await readdir(this.directory)).flatMap(name => {
      const match = pattern.exec(name);
      return match ? [Number(match[1])] : [];
    });
    for (const index of archives.sort((a, b) => b - a)) {
      if (index >= keep) await rm(`${this.path}.${index}`);
      else await rename(`${this.path}.${index}`, `${this.path}.${index + 1}`);
    }
    if (keep) await rename(this.path, this.path + ".1");
    else await rm(this.path);
  }
}

export class Logging {
  private readonly engine: Logger;
  private readonly general: Logger;
  private readonly files: Record<Destination, LogFile>;

  constructor(home: string, warn: (message: string) => void) {
    const directory = join(home, "logs");
    this.files = {
      engine: new LogFile(directory, "engine", warn),
      general: new LogFile(directory, "general", warn),
      task: new LogFile(directory, "task", warn),
    };
    this.engine = this.files.engine.logger();
    this.general = this.files.general.logger();
  }

  configure(settings: Readonly<LogSettings>) {
    for (const file of Object.values(this.files)) file.settings = settings;
  }

  forTask(id: string): Context["logging"] {
    return { general: this.general, task: this.files.task.logger(`[Task ID: ${id}] `) };
  }

  error(error: unknown) {
    if (this.engine.isDebugOn()) this.engine.log(error instanceof Error ? error.stack ?? error.message : String(error));
  }

  async flush() {
    await Promise.all(Object.values(this.files).map(file => file.flush()));
  }
}
