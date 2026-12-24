import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import type { SessionHost } from "../api.ts";
import type { Position } from "../engine/position.ts";

interface Ceiling { allowedTools: string[] }
interface Handle { update(value: Ceiling): void; dispose(): void }
interface Provider {
  registerSubagentCapabilityCeiling(options: { sessionId: string; source: string; ceiling: Ceiling }): Handle;
}

export class Delegation {
  private handle?: Handle;

  apply(position: Position, host: SessionHost, original: string[]) {
    const allowed = position.workerTools(original);
    if (!allowed) {
      this.dispose();
      return;
    }
    const ceiling = { allowedTools: Array.from(new Set(allowed)) };
    if (this.handle) this.handle.update(ceiling);
    else this.handle = this.connect(host, ceiling);
  }

  private connect(host: SessionHost, ceiling: Ceiling) {
    const entry = host.toolSource("subagent");
    if (entry && isAbsolute(entry)) {
      const provider: Provider = createRequire(entry)("pi-subagents/capability-ceiling");
      return provider.registerSubagentCapabilityCeiling({
        source: "pi-foreman", ceiling, sessionId: host.id,
      });
    }
  }

  dispose() {
    if (!this.handle) return;
    this.handle.dispose();
    this.handle = undefined;
  }
}
