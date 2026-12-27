import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type Context, type ToolContext } from "../../../../api.ts";
import type { Questionnaire } from "./questionnaire.ts";
import type { Prd } from "./prd.ts";

const empty = Type.Object({});
const text = Type.String({ pattern: "\\S" });
const strict = { additionalProperties: false };
const step_id = Type.String({ pattern: "^S[0-9]{3,}$" });
const identify = Type.Object({ step_id }, strict);
const overview = Type.Object({ overview: text }, strict);
const replacement = { match: text, text: Type.String() };
const passage = Type.Object(replacement, strict);
const instructions = Type.Object({ title: text, instructions: text, verification: text }, strict);
const edit = Type.Object({
  step_id, field: Type.Enum(["title", "instructions", "verification"] as const), ...replacement,
}, strict);
const reference = Type.Object({ step_id, reference: Type.String({ pattern: "^[RODF][0-9]{3,}$" }) }, strict);
const completion = Type.Object({ id: text, done: Type.Boolean() });
const labels = { requirements: "Requirements", open_decisions: "Open Decisions", decisions: "Decisions", files: "Files" };
type Kind = keyof typeof labels;
const kinds = Object.keys(labels) as Kind[];
const sections: Record<string, Kind> = { R: "requirements", O: "open_decisions", D: "decisions", F: "files" };
type Item = Static<typeof instructions> & { id: string } & Record<Kind, string[]>;
export interface Plan { overview: string; steps: Item[] }
interface Draft { plan?: Plan; progress: Record<string, boolean>; planSequence: number }

export class ImplementationPlan extends Artifact {
  readonly label = "Implementation Plan";
  readonly description = "Breaks the work into steps with instructions, verification criteria and links to requirements, Open Decisions, architectural decisions and file operations.";
  private draft: Draft = { progress: {}, planSequence: 0 };

  static override tools() {
    return {
      read: new ReadPlan(),
      set_overview: new SetOverview(),
      edit_overview: new EditOverview(),
      create_step: new CreateStep(),
      edit_step: new EditStep(),
      add_reference: new AddReference(),
      remove_reference: new RemoveReference(),
      remove_step: new RemoveStep(),
      progress: new Progress(),
    };
  }

  get content() { return this.draft.plan; }
  get progress() { return this.draft.progress; }
  private get writing() { return this.draft.plan ??= { overview: "", steps: [] }; }
  private get hasPrd() {
    const prd: Prd | undefined = this.artifacts.find("prd");
    return !!prd?.complete();
  }
  get editable() {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    return questionnaire.complete() && this.hasPrd;
  }
  get progressLabel() {
    if (!this.content) return "";
    const count = this.content.steps.length;
    return (count - this.incomplete().length) + "/" + count + " complete";
  }

  async read() {
    const [draft] = await this.query<[Draft | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.draft = draft ?? { progress: {}, planSequence: 0 };
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  private async persist() {
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: this.draft });
  }

  summary() { return JSON.stringify({ plan: this.content, progress: this.progress }, null, 2); }

  private replace(source: string, match: string, text: string, label: string) {
    const start = source.indexOf(match);
    if (start === -1 || source.lastIndexOf(match) !== start) throw new Error("Expected a unique " + label + " passage");
    return source.slice(0, start) + text + source.slice(start + match.length);
  }

  private async save(result: string) {
    await this.persist();
    return result;
  }

  overview(text: string) {
    if (!text.trim()) throw new Error("Missing plan overview");
    this.writing.overview = text;
    return this.save("Plan overview updated");
  }

  reviseOverview(change: Static<typeof passage>) {
    return this.overview(this.replace(this.content?.overview ?? "", change.match, change.text, "Plan overview"));
  }

  create(input: Static<typeof instructions>) {
    const id = "S" + String(++this.draft.planSequence).padStart(3, "0");
    this.writing.steps.push({ ...input, id, files: [], decisions: [], open_decisions: [], requirements: [] });
    return this.save(id);
  }

  private revised(id: string) {
    delete this.progress[id];
    return this.save(id);
  }

  private step(id: string) {
    const step = this.content?.steps.find(item => item.id === id);
    if (!step) throw new Error("Unknown record: " + id);
    return step;
  }

  async change({ step_id, field, match, text }: Static<typeof edit>) {
    const item = this.step(step_id);
    const result = this.replace(item[field], match, text, field);
    if (!result.trim()) throw new Error(step_id + ": missing " + field);
    if (result === item[field]) return step_id;
    item[field] = result;
    return this.revised(step_id);
  }

  remove(id: string) {
    const item = this.step(id);
    this.writing.steps = this.writing.steps.filter(s => s !== item);
    return this.revised(id);
  }

  link(input: Static<typeof reference>, add: boolean) {
    const { step_id, reference: target } = input;
    const step = this.step(step_id);
    const kind = sections[target[0]];
    const refs = new Set(step[kind]);
    if (add) {
      const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
      const { book } = questionnaire;
      const records = kind === "open_decisions" ? book.openDecisions : book[kind];
      if (!records.some(row => row.id === target)) throw new Error("Unknown record: " + target);
      if (refs.has(target)) throw new Error(step_id + ": already linked to " + target);
      refs.add(target);
    } else if (!refs.delete(target)) throw new Error(step_id + ": not linked to " + target);
    step[kind] = [...refs];
    return this.revised(step_id);
  }

  async invalidate(affected: Set<string>) {
    await this.read();
    const impacted = this.content?.steps.filter(s => Object.hasOwn(this.progress, s.id) &&
      kinds.some(k => s[k].some(ref => affected.has(ref))));
    if (!impacted?.length) return;
    for (const step of impacted) delete this.progress[step.id];
    await this.persist();
  }

  report({ id, done }: Static<typeof completion>) {
    if (!this.content) throw new Error("Missing implementation plan");
    this.step(id);
    this.progress[id] = done;
    return this.save("Incomplete: " + (this.incomplete().join(", ") || "none"));
  }

  incomplete() {
    if (!this.content) throw new Error("Missing implementation plan");
    return this.content.steps.flatMap(item => this.progress[item.id] ? [] : [item.id]);
  }

  private dependencies(step: Item) {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const files = questionnaire.book.files.filter(f => step.files.includes(f.id) && f.status === "EXAMINED");
    const decisions = questionnaire.upstream(questionnaire.decisionsFor(files)).filter(d => d.status === "EXAMINED");
    const { requirements, openDecisions } = questionnaire.origins(decisions);
    return { requirements, open_decisions: openDecisions, decisions, files };
  }

  private stepIssues(step: Item) {
    const errors: string[] = [];
    if (!step.instructions.trim()) errors.push("missing instructions");
    if (!step.verification.trim()) errors.push("missing verification");
    if (!step.files.length) errors.push("missing file operation");
    const required = this.dependencies(step);
    for (const kind of kinds) {
      const ids = required[kind].map(item => item.id);
      for (const id of new Set(step[kind])) {
        if (!ids.includes(id)) errors.push("unknown or ineligible " + kind + " reference " + id);
      }
      for (const id of ids) if (!step[kind].includes(id)) errors.push("missing " + kind + " reference " + id);
    }
    return errors.map(error => step.id + ": " + error);
  }

  issues() {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const errors = questionnaire.deficiencies();
    if (!this.hasPrd) errors.push("Missing PRD");
    if (!this.content) return errors.concat("Missing plan");
    if (!this.content.overview.trim()) errors.push("Missing plan overview");
    const { requirements, openDecisions, decisions, files } = questionnaire.book;
    const needed = { requirements, open_decisions: openDecisions, decisions: decisions.filter(d => d.status === "EXAMINED"),
      files: files.filter(f => f.status === "EXAMINED") };
    const seen = new Set<string>();
    const covered = new Set<string>();
    for (const item of this.content.steps) {
      if (seen.has(item.id)) errors.push("Duplicate step " + item.id);
      seen.add(item.id);
      errors.push(...this.stepIssues(item));
      for (const kind of kinds) item[kind].forEach(id => covered.add(id));
    }
    for (const kind of kinds) {
      for (const row of needed[kind]) if (!covered.has(row.id)) errors.push("Missing " + kind + " coverage: " + row.id);
    }
    return errors;
  }

  complete() { return this.issues().length === 0; }

  render(theme: Theme) {
    const view = new Container();
    const markdown = getMarkdownTheme();
    const { steps, overview } = this.content!;
    view.addChild(new Markdown(overview, 0, 0, markdown));
    for (const item of steps) {
      view.addChild(new Text(theme.fg("accent", theme.bold("\n" + item.id + "  " + item.title)), 0, 0));
      const links = kinds.filter(k => item[k].length).map(k => labels[k] + ": " + item[k].join(", "));
      view.addChild(new Text(theme.fg("muted", links.join("  ·  ")), 0, 0));
      view.addChild(new Markdown(item.instructions, 0, 0, markdown));
      view.addChild(new Text(theme.bold("Verify:") + " " + item.verification, 0, 0));
    }
    return view;
  }
}

class ReadPlan extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt("Read the implementation plan and current progress.").register({ key: "full.plan.read", name: "Read Implementation Plan", group: "Implementation Plan Tools" });

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.summary();
  }
}

class SetOverview extends ArtifactTool<typeof overview> {
  readonly scope = "WRITE";
  readonly parameters = overview;
  readonly description = new TextPrompt("Set the Markdown implementation strategy overview.").register({ key: "full.plan.set_overview", name: "Set Plan Overview", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof overview>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.overview(input.overview);
  }
}

class EditOverview extends ArtifactTool<typeof passage> {
  readonly scope = "WRITE";
  readonly parameters = passage;
  readonly description = new TextPrompt("Replace a unique exact passage in the Plan overview.").register({ key: "full.plan.edit_overview", name: "Edit Plan Overview", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof passage>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.reviseOverview(input);
  }
}

class CreateStep extends ArtifactTool<typeof instructions> {
  readonly scope = "WRITE";
  readonly parameters = instructions;
  readonly description = new TextPrompt(
    "Create an implementation step. Add its Questionnaire references separately.",
  ).register({ key: "full.plan.create_step", name: "Create Plan Step", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof instructions>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.create(input);
  }
}

class EditStep extends ArtifactTool<typeof edit> {
  readonly scope = "WRITE";
  readonly parameters = edit;
  readonly description = new TextPrompt("Replace a unique exact passage in one field of a Plan step.").register({ key: "full.plan.edit_step", name: "Edit Plan Step", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof edit>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.change(input);
  }
}

class AddReference extends ArtifactTool<typeof reference> {
  readonly scope = "WRITE";
  readonly parameters = reference;
  readonly description = new TextPrompt(
    "Link one requirement, Open Decision, architecture decision or file operation by ID.",
  ).register({ key: "full.plan.add_reference", name: "Add Reference", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof reference>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.link(input, true);
  }
}

class RemoveReference extends ArtifactTool<typeof reference> {
  readonly scope = "WRITE";
  readonly parameters = reference;
  readonly description = new TextPrompt("Unlink one Questionnaire ID from a Plan step.").register({ key: "full.plan.remove_reference", name: "Remove Reference", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof reference>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.link(input, false);
  }
}

class RemoveStep extends ArtifactTool<typeof identify> {
  readonly scope = "WRITE";
  readonly parameters = identify;
  readonly description = new TextPrompt("Remove one implementation step.").register({ key: "full.plan.remove_step", name: "Remove Plan Step", group: "Implementation Plan Tools" });

  override available(ctx: Context) {
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.editable;
  }
  run(ctx: ToolContext, input: Static<typeof identify>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.remove(input.step_id);
  }
}

class Progress extends ArtifactTool<typeof completion> {
  readonly scope = "WRITE";
  readonly parameters = completion;
  readonly description = new TextPrompt(
    "Report completion or reopening of an approved implementation step.",
  ).register({ key: "full.plan.progress", name: "Report Progress", group: "Implementation Plan Tools" });

  run(ctx: ToolContext, input: Static<typeof completion>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const plan: ImplementationPlan = ctx.artifacts.get("plan");
    return plan.report(input);
  }
}
