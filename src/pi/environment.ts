import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SessionHost } from "../api.ts";
import type { Query } from "../engine/artifacts.ts";
import type { Environment } from "../engine/context.ts";
import type { Settings } from "../settings.ts";

/** Only the session identity and tool provenance cross the join boundary. */
export class PiHost implements SessionHost {
  readonly id: string;
  readonly #pi: ExtensionAPI;

  constructor(pi: ExtensionAPI, ctx: ExtensionContext) {
    this.#pi = pi;
    this.id = ctx.sessionManager.getSessionId();
  }

  toolSource(name: string) {
    return this.#pi.getAllTools().find(tool => tool.name === name)?.sourceInfo.path;
  }
}

export class SessionEnvironment extends PiHost implements Environment {
  readonly cwd: string;
  readonly tree?: string;
  readonly settings: Settings;
  readonly logging: Environment["logging"];
  readonly query: Query;
  activeTools: string[];
  private readonly history: ExtensionContext["sessionManager"];

  constructor(pi: ExtensionAPI, ctx: ExtensionContext, settings: Settings, query: Query,
    logging: Environment["logging"], tree?: string) {
    super(pi, ctx);
    this.history = ctx.sessionManager;
    this.cwd = ctx.cwd;
    this.activeTools = pi.getActiveTools();
    this.tree = tree;
    this.settings = settings;
    this.logging = logging;
    this.query = query;
  }

  userMessages() { return this.messages("user"); }

  hasAssistantQuote(quote: string) {
    const words = (value: string) => value.trim().replace(/\s+/g, " ");
    const exact = words(quote);
    for (const message of this.messages("assistant")) if (words(message).includes(exact)) return true;
    return false;
  }

  private *messages(role: "user" | "assistant") {
    for (const entry of this.history.getBranch()) {
      if (entry.type !== "message") continue;
      const message = entry.message;
      if (message.role === role) {
        const parts = message.content;
        if (typeof parts === "string") yield parts;
        else yield parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
      }
    }
  }
}
