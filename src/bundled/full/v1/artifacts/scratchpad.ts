import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, type ToolContext } from "../../../../api.ts";
import { Instruction } from "../prompts/instruction.ts";
import { PlanningText } from "../prompts/planning.ts";

const empty = Type.Object({});
const text = Type.String({ pattern: "\\S" });
const changes = Type.Union([
  Type.Object({ action: Type.Literal("append"), text }),
  Type.Object({ action: Type.Literal("replace"), match: text, text: Type.String() }),
]);
type Change = Static<typeof changes>;

export class Scratchpad extends Artifact {
  readonly label = "Scratchpad";
  readonly description = "Shared working notes, research and ideas. These notes do not define the approved scope.";
  content = "";

  static validate(tool: ArtifactTool, input: unknown) {
    if (!Check(tool.parameters, input)) throw new Error("Invalid submission: " + tool.description.static);
  }

  static override tools() {
    return { read: new ReadNotes(), write: new EditNotes() };
  }

  async read() {
    const [notes] = await this.query<[string | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.content = notes ?? "";
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  async revise(change: Change) {
    const body = change.action === "append" ? this.content + change.text : this.replace(change.match, change.text);
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body });
    this.content = body;
    return "Scratchpad updated";
  }

  private replace(match: string, value: string) {
    const start = this.content.indexOf(match);
    if (start === -1 || this.content.lastIndexOf(match) !== start) throw new Error("Expected a unique scratchpad passage");
    return this.content.slice(0, start) + value + this.content.slice(start + match.length);
  }

  complete() { return this.content.trim().length > 0; }
  render() { return new Markdown(this.content, 0, 0, getMarkdownTheme()); }
}

class ReadNotes extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new Instruction("scratchpad.read", "Read the shared scratchpad.\n\n" + PlanningText.scratch);

  run(ctx: ToolContext, input: Static<typeof empty>) {
    Scratchpad.validate(this, input);
    const scratchpad: Scratchpad = ctx.artifacts.get("scratchpad");
    return scratchpad.content;
  }
}

class EditNotes extends ArtifactTool<typeof changes> {
  readonly scope = "WRITE";
  readonly parameters = changes;
  readonly description = new Instruction("scratchpad.write", "Append notes or replace a unique scratchpad passage.");

  run(ctx: ToolContext, input: Change) {
    Scratchpad.validate(this, input);
    const scratchpad: Scratchpad = ctx.artifacts.get("scratchpad");
    return scratchpad.revise(input);
  }
}
