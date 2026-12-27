import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type ToolContext } from "../../../../api.ts";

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
  readonly description = new TextPrompt(
    `Read the shared scratchpad.

Preserve working knowledge for later participants without repeating investigations. This shared Markdown scratchpad is not authority for requirements, decisions or changes. Use targeted edits.
# Scratchpad
## Discovery findings
## Existing architecture and relevant implementations
## Technical references and evidence
## Investigation results
## Working observations
## Outstanding investigation
## Implementation notes
## Verification findings
Preserve section order, heading hierarchy, formatting, terminology and requirement IDs. Be concise and unambiguous. Avoid unnecessary jargon and repetition, omit genuinely inapplicable sections and leave no placeholders.`,
  ).register({ key: "lightweight.scratchpad.read", name: "Read Scratchpad", group: "Scratchpad Tools" });

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const scratchpad: Scratchpad = ctx.artifacts.get("scratchpad");
    return scratchpad.content;
  }
}

class EditNotes extends ArtifactTool<typeof changes> {
  readonly scope = "WRITE";
  readonly parameters = changes;
  readonly description = new TextPrompt("Append notes or replace a unique scratchpad passage.").register({ key: "lightweight.scratchpad.write", name: "Edit Scratchpad", group: "Scratchpad Tools" });

  run(ctx: ToolContext, input: Change) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const scratchpad: Scratchpad = ctx.artifacts.get("scratchpad");
    return scratchpad.revise(input);
  }
}
