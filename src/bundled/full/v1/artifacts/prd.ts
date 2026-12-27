import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type Context, type ToolContext } from "../../../../api.ts";
import type { Questionnaire } from "./questionnaire.ts";

const empty = Type.Object({});
const text = Type.String({ pattern: "\\S" });
const draft = Type.Object({ markdown: text });
const revision = Type.Object({ match: text, text: Type.String() }, { additionalProperties: false });

export class Prd extends Artifact {
  readonly label = "PRD";
  readonly description = "Product requirements, observable behavior and acceptance criteria.";
  content: string | undefined;

  static override tools() {
    return { read: new ReadPrd(), write: new DraftPrd(), edit: new EditPrd() };
  }

  async read() {
    [this.content] = await this.query<[string | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  async write(markdown: string) {
    if (!markdown.trim()) throw new Error("Missing PRD");
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: markdown });
    this.content = markdown;
  }

  edit({ match, text }: Static<typeof revision>) {
    const source = this.content ?? "";
    const start = source.indexOf(match);
    if (start === -1 || source.lastIndexOf(match) !== start) throw new Error("Expected a unique PRD passage");
    return this.write(source.slice(0, start) + text + source.slice(start + match.length));
  }

  complete() { return Boolean(this.content?.trim()); }
  render() { return new Markdown(this.content!, 0, 0, getMarkdownTheme()); }
}

class ReadPrd extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt("Read the PRD.").register({ key: "full.prd.read", name: "Read PRD", group: "Product Requirements Tools" });

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const prd: Prd = ctx.artifacts.get("prd");
    return prd.content ?? "";
  }
}

class DraftPrd extends ArtifactTool<typeof draft> {
  readonly scope = "WRITE";
  readonly parameters = draft;
  readonly description = new TextPrompt("Submit one Markdown PRD.").register({ key: "full.prd.write", name: "Write PRD", group: "Product Requirements Tools" });

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.complete();
  }
  run(ctx: ToolContext, input: Static<typeof draft>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const prd: Prd = ctx.artifacts.get("prd");
    return prd.write(input.markdown);
  }
}

class EditPrd extends ArtifactTool<typeof revision> {
  readonly scope = "WRITE";
  readonly parameters = revision;
  readonly description = new TextPrompt("Replace a unique exact passage in the PRD.").register({ key: "full.prd.edit", name: "Edit PRD", group: "Product Requirements Tools" });

  override available(ctx: Context) {
    const questionnaire: Questionnaire = ctx.artifacts.get("questionnaire");
    return questionnaire.complete();
  }
  run(ctx: ToolContext, input: Static<typeof revision>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const prd: Prd = ctx.artifacts.get("prd");
    return prd.edit(input);
  }
}
