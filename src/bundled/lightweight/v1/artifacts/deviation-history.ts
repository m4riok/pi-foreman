import { randomUUID } from "node:crypto";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, type Context, type Page, type ToolContext } from "../../../../api.ts";
import type { Discrepancy } from "../git.ts";
import { Instruction } from "../prompts/instruction.ts";

const text = Type.String({ pattern: "\\S" });

const reply = Type.Object({
  id: text,
  response: Type.Enum(["ACKNOWLEDGED", "NOT_MINE"] as const),
  explanation: text,
  action: Type.Optional(text),
});

interface Occurrence extends Discrepancy {
  tree: string;
  id: string;
  present: boolean;
  response: "PENDING" | Static<typeof reply>["response"];
  explanation?: string;
  action?: string;
}

export class DeviationHistory extends Artifact {
  override readonly exposed = false;
  content: Occurrence[] = [];

  static validate(tool: ArtifactTool, input: unknown) {
    if (!Check(tool.parameters, input)) throw new Error("Invalid submission: " + tool.description.static);
  }

  static override tools() {
    return { acknowledge: new Respond() };
  }

  async read() {
    const [history] = await this.query<[Occurrence[] | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.content = history ?? [];
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  private async persist() {
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: this.content });
  }

  get pending() { return this.content.filter(item => item.response === "PENDING"); }
  get status() {
    const active = this.content.filter(item => item.present && item.response !== "NOT_MINE");
    return active.length ? "⚠ " + active.map(item => item.response + " " + item.path).join(", ") : "";
  }

  private key(change: Discrepancy) {
    return JSON.stringify([change.operation, change.path, change.destination]);
  }

  async observe(tree: string, changes: Discrepancy[]) {
    const current = new Map(changes.map(change => [this.key(change), change]));
    for (const item of this.content) {
      if (item.tree === tree && item.present) item.present = current.delete(this.key(item));
    }
    for (const change of current.values()) {
      this.content.push({ tree, id: randomUUID(), ...change, response: "PENDING", present: true });
    }
    await this.persist();
  }

  async respond(input: Static<typeof reply>) {
    const item = this.pending.find(entry => entry.id === input.id);
    if (!item) throw new Error("Unknown record: " + input.id);
    if (input.response === "ACKNOWLEDGED" && !input.action) throw new Error("Describe the intended corrective action");
    Object.assign(item, input);
    await this.persist();
    return this.pending.length + " pending";
  }

  async page(): Promise<Page> {
    await this.read();
    return {
      label: "Deviation history", description: "Observed changes and the responses to them.",
      content: JSON.stringify(this.content, null, 2),
    };
  }
}

class Respond extends ArtifactTool<typeof reply> {
  readonly scope = "WRITE";
  readonly parameters = reply;
  readonly description = new Instruction("deviation-history.acknowledge", "Record a response to one pending deviation for your delegation tree.");

  override available(ctx: Context) {
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    return history.pending.length > 0;
  }
  run(ctx: ToolContext, input: Static<typeof reply>) {
    DeviationHistory.validate(this, input);
    const history: DeviationHistory = ctx.artifacts.get("deviation-history");
    return history.respond(input);
  }
}
