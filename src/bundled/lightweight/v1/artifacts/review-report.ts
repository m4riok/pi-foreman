import { normalize } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { Artifact, ArtifactTool, TextPrompt, type ToolContext } from "../../../../api.ts";
import type { Plan } from "./plan.ts";
import type { Questionnaire } from "./questionnaire.ts";

const criteria = {
  file_implementation: {
    title: "File Implementation",
    dimensions: { operation: "Operation", declared_change: "Declared change" },
  },
  file_scope: {
    title: "File Scope Compliance",
    dimensions: {
      undeclared_mechanisms: "Undeclared mechanisms", additional_behavior: "Additional behavior",
      unauthorized_assumptions: "Unauthorized assumptions", unrelated_changes: "Unrelated changes",
      excessive_implementation: "Excessive implementation",
    },
  },
  requirement: {
    title: "Requirements",
    dimensions: { fulfillment: "Fulfillment", observable_behavior: "Observable behavior", owner_intent: "Owner intent" },
  },
  open_decision: {
    title: "Open Decisions",
    dimensions: { resolution_fidelity: "Resolution fidelity", unauthorized_reinterpretation: "Unauthorized reinterpretation" },
  },
  architectural_decision: {
    title: "Architectural Decisions",
    dimensions: { mechanism: "Mechanism", operation: "Operation", effects: "Effects" },
  },
  plan_step: {
    title: "Implementation Steps",
    dimensions: { completion: "Completion", instruction_adherence: "Instruction adherence", verification: "Verification" },
  },
  overall_scope: {
    title: "Overall Scope Compliance",
    dimensions: { undeclared_files: "Undeclared files", cross_cutting_behavior: "Cross-cutting behavior",
      unattributed_scope_expansion: "Unattributed scope expansion" },
  },
};

export type Kind = keyof typeof criteria;
const kinds = Object.keys(criteria) as Kind[];
const strategies = { free: "Free Review", sequential: "Sequential Review", targeted: "Targeted Review" };
export type Strategy = keyof typeof strategies;
export interface Target { kind: Kind; id: string }

const strict = { additionalProperties: false };
const empty = Type.Object({});
const explanation = Type.String({ pattern: "\\S", maxLength: 1000 });
const id = Type.String({ pattern: "\\S" });
const reference = Type.String({ pattern: "\\S", maxLength: 500 });
const assessment = Type.Union([
  Type.Object({ status: Type.Literal("PASS"), assessment: explanation, discrepancies: Type.Null() }, strict),
  Type.Object({ status: Type.Enum(["PARTIAL", "FAIL"] as const), assessment: explanation, discrepancies: explanation }, strict),
]);
const evidence = { file: id, reference, observation: explanation };
const change = { description: explanation, reference };
type Assessment = Static<typeof assessment>;
type Verdict = Assessment["status"];

const finish = Type.Object({ id, kind: Type.Enum(kinds) }, strict);
const evidenceEdits = [
  Type.Object({ investigation: Type.String({ pattern: "\\S", maxLength: 2000 }) }, strict),
  Type.Object({ add_evidence: Type.Object(evidence, strict) }, strict),
  Type.Object({ update_evidence: Type.Object({ id, ...evidence }, strict) }, strict),
  Type.Object({ remove_evidence: id }, strict),
] as const;
const assessments = {
  file_implementation: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.file_implementation.dimensions)), assessment }, strict),
      Type.Object({ contribution_id: id, assessment }, strict),
    ]),
  }, strict),
  file_scope: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.file_scope.dimensions)), assessment }, strict),
      Type.Object({ add_change: Type.Object(change, strict) }, strict),
      Type.Object({ update_change: Type.Object({ id, ...change }, strict) }, strict),
      Type.Object({ remove_change: id }, strict),
      Type.Object({ change_id: id, authorization: assessment }, strict),
      Type.Object({ change_id: id, link_operation: id }, strict),
      Type.Object({ change_id: id, unlink_operation: id }, strict),
    ]),
  }, strict),
  requirement: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.requirement.dimensions)), assessment }, strict),
    ]),
  }, strict),
  open_decision: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.open_decision.dimensions)), assessment }, strict),
    ]),
  }, strict),
  architectural_decision: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.architectural_decision.dimensions)), assessment }, strict),
      Type.Object({ contribution_id: id, assessment }, strict),
    ]),
  }, strict),
  plan_step: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.plan_step.dimensions)), assessment }, strict),
    ]),
  }, strict),
  overall_scope: Type.Object({
    id, edit: Type.Union([
      ...evidenceEdits,
      Type.Object({ dimension: Type.Enum(Object.keys(criteria.overall_scope.dimensions)), assessment }, strict),
    ]),
  }, strict),
};
type Edit = Static<(typeof assessments)[Kind]>["edit"];
type Change = Extract<Edit, { update_change: unknown }>["update_change"] & {
  file_operation_ids: string[]; authorization?: Assessment;
};
interface Findings {
  investigation?: string;
  evidence: Extract<Edit, { update_evidence: unknown }>["update_evidence"][];
  findings: Record<string, Assessment>;
  contributions: { id: string; contribution_id: string; target: string; assessment: Assessment }[];
  changes: Change[];
}
interface Contribution { occurrence: string; strategy: string; input: Findings; finished: boolean }
interface ReviewItem extends Target { contributions: Contribution[] }
interface Dimension { key: string; name: string; result: Assessment; change?: Change }

type Item = NonNullable<ReviewReport["content"]>["items"][number];
interface View { theme: Theme; body: Container }

interface Report {
  items: ReviewItem[];
  pending: Target[];
  sequence: Record<"A" | "E" | "X", number>;
}

export class ReviewReport extends Artifact {
  readonly label = "Review Report";
  readonly description = "Shows how the implementation matches the approved scope, with independent findings and aggregate verdicts.";
  private data!: Report;
  strategy!: Strategy;

  static override tools() {
    return {
      read: new ReadReview(),
      assess_file_implementation: new AssessFileImplementation(),
      assess_file_scope: new AssessFileScope(),
      assess_requirement: new AssessRequirement(),
      assess_open_decision: new AssessOpenDecision(),
      assess_architectural_decision: new AssessArchitecturalDecision(),
      assess_plan_step: new AssessPlanStep(),
      assess_overall_scope: new AssessOverallScope(),
      finish: new FinishAssessment(),
    };
  }

  get pending() { return this.data.pending; }
  hasFindings() { return this.data.items.some(item => item.contributions.length > 0); }
  complete() { return this.data.items.length > 0 && this.pending.length === 0; }

  async read() {
    const [report] = await this.query<[Report | undefined]>(
      "SELECT VALUE body FROM ONLY type::record('documents', [$task, $name])", { task: this.task, name: this.id });
    this.data = report ?? { items: [], pending: [], sequence: { E: 0, A: 0, X: 0 } };
  }

  async delete() {
    await this.query("DELETE type::record('documents', [$task, $name])", { task: this.task, name: this.id });
  }

  private async persist() {
    await this.query("UPSERT type::record('documents', [$task, $name]) SET body = $body",
      { task: this.task, name: this.id, body: this.data });
  }

  private require<T extends { id: string }>(records: T[], id: string) {
    const item = records.find(entry => entry.id === id);
    if (!item) throw new Error("Unknown record: " + id);
    return item;
  }

  private next(type: keyof Report["sequence"]) {
    return type + String(++this.data.sequence[type]).padStart(3, "0");
  }

  private same(a: Target, b: Target) { return a.id === b.id && a.kind === b.kind; }
  isCurrent(target: Target) { return !!this.pending.length && this.same(target, this.pending[0]); }

  async begin(plan: Plan) {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const { files, decisions, openDecisions, requirements } = questionnaire.book;
    const subjects: Record<Kind, string[]> = {
      file_implementation: files.map(f => f.id),
      file_scope: Array.from(new Set(files.map(f => normalize(f.path)))),
      requirement: requirements.map(r => r.id),
      open_decision: openDecisions.map(q => q.id),
      architectural_decision: decisions.map(d => d.id),
      plan_step: plan.steps.map(s => s.id),
      overall_scope: ["overall"],
    };
    this.data.pending = kinds.flatMap(kind => subjects[kind].map(id => ({ kind, id })));
    this.data.items = this.pending.map(target => ({
      ...target, contributions: this.data.items.find(item => this.same(item, target))?.contributions ?? [],
    }));
    await this.persist();
  }

  previous(occurrence: string, target?: Target) {
    return this.data.items.flatMap(item => {
      const own = item.contributions.find(c => c.occurrence === occurrence);
      if (!own || (target && !this.same(item, target))) return [];
      return [{ id: item.id, kind: item.kind, input: own.input }];
    });
  }

  private subject(target: Target) {
    const item = this.data.items.find(candidate => this.same(candidate, target));
    if (!item) throw new Error("Unknown " + target.kind + " target: " + target.id);
    if (this.strategy !== "free" && !this.isCurrent(item)) throw new Error("Current item: " + JSON.stringify(this.pending[0], null, 2));
    return item;
  }

  private destinations({ kind, id }: Target) {
    const destinations = new Map<string, string>();
    if (kind === "file_implementation") {
      const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
      for (const link of this.require(questionnaire.book.files, id).links) destinations.set(link.id, link.decision_id);
    } else if (kind === "architectural_decision") {
      const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
      for (const link of this.require(questionnaire.book.decisions, id).links) {
        destinations.set(link.id, questionnaire.target(link));
      }
    }
    return destinations;
  }

  private verifyOperation(path: string, id: string) {
    const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
    const file = questionnaire.book.files.find(f => f.id === id);
    if (!file || normalize(file.path) !== path) throw new Error(id + " is not an approved operation for " + path);
  }

  private assessLink(target: Target, input: Findings, edit: Extract<Edit, { contribution_id: string }>) {
    const destination = this.destinations(target).get(edit.contribution_id);
    if (destination === undefined) throw new Error(edit.contribution_id + " is not a contribution of " + target.id);
    const previous = input.contributions.find(c => c.contribution_id === edit.contribution_id);
    if (previous) {
      previous.assessment = edit.assessment;
      previous.target = destination;
      return previous.id;
    }
    const id = this.next("A");
    input.contributions.push({ ...edit, id, target: destination });
    return id;
  }

  private remove<T extends { id: string }>(list: T[], id: string) {
    const item = this.require(list, id);
    list.splice(list.indexOf(item), 1);
    return id;
  }

  private authorization(path: string, input: Findings, edit: Extract<Edit, { change_id: string }>) {
    const change = this.require(input.changes, edit.change_id);
    const ids = change.file_operation_ids;
    if ("authorization" in edit) change.authorization = edit.authorization;
    if ("link_operation" in edit) {
      this.verifyOperation(path, edit.link_operation);
      if (ids.includes(edit.link_operation)) throw new Error(change.id + ": already linked to " + edit.link_operation);
      ids.push(edit.link_operation);
    }
    if ("unlink_operation" in edit) {
      if (!ids.includes(edit.unlink_operation)) throw new Error(change.id + ": not linked to " + edit.unlink_operation);
      change.file_operation_ids = ids.filter(id => id !== edit.unlink_operation);
    }
    return change.id;
  }

  private revise(target: Target, input: Findings, edit: Edit) {
    if ("contribution_id" in edit) return this.assessLink(target, input, edit);
    if ("change_id" in edit) return this.authorization(target.id, input, edit);
    if ("remove_evidence" in edit) return this.remove(input.evidence, edit.remove_evidence);
    if ("remove_change" in edit) return this.remove(input.changes, edit.remove_change);
    if ("add_evidence" in edit) {
      const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
      questionnaire.checkRelativePath(edit.add_evidence.file);
      const id = this.next("E");
      input.evidence.push({ id, ...edit.add_evidence });
      return id;
    }
    if ("update_evidence" in edit) {
      const evidence = edit.update_evidence;
      const questionnaire: Questionnaire = this.artifacts.get("questionnaire");
      questionnaire.checkRelativePath(evidence.file);
      Object.assign(this.require(input.evidence, evidence.id), evidence);
      return evidence.id;
    }
    if ("add_change" in edit) {
      const id = this.next("X");
      input.changes.push({ id, ...edit.add_change, file_operation_ids: [] });
      return id;
    }
    if ("update_change" in edit) {
      const change = edit.update_change;
      Object.assign(this.require(input.changes, change.id), change);
      return change.id;
    }
    if ("dimension" in edit) input.findings[edit.dimension] = edit.assessment;
    else input.investigation = edit.investigation;
    return target.id;
  }

  async edit(occurrence: string, target: Target, edit: Edit) {
    const item = this.subject(target);
    const prior = item.contributions.find(c => c.occurrence === occurrence);
    const input = prior?.input ?? { evidence: [], changes: [], contributions: [], findings: {} };
    const result = this.revise(item, input, edit);
    if (prior) prior.finished = false;
    else item.contributions.push({ input, occurrence, finished: false, strategy: strategies[this.strategy] });
    if (!this.pending.some(t => this.same(t, target))) this.pending.push(target);
    await this.persist();
    return result;
  }

  private validate(target: Target, input: Findings) {
    const missing: string[] = [];
    if (!input.investigation) missing.push("investigation");
    for (const key of Object.keys(criteria[target.kind].dimensions)) if (!input.findings[key]) missing.push(key);
    const destinations = this.destinations(target);
    for (const id of destinations.keys()) {
      if (!input.contributions.some(c => c.contribution_id === id)) missing.push("assessment for " + id);
    }
    for (const change of input.changes) {
      const operations = change.file_operation_ids;
      operations.forEach(id => this.verifyOperation(target.id, id));
      if (!change.authorization) missing.push("authorization for " + change.id);
      if (!operations.length && change.authorization?.status === "PASS") {
        throw new Error(change.id + ": A change with no supporting file operation cannot pass authorization");
      }
    }
    if (missing.length) throw new Error(target.id + ": missing " + missing.join(", "));
    input.contributions = input.contributions.flatMap(contribution => {
      const target = destinations.get(contribution.contribution_id);
      return target === undefined ? [] : [{ ...contribution, target }];
    });
  }

  async finish(occurrence: string, target: Target) {
    const item = this.subject(target);
    const entry = item.contributions.find(c => c.occurrence === occurrence);
    if (!entry) throw new Error(item.id + ": missing investigation and assessment findings");
    this.validate(item, entry.input);
    entry.finished = true;
    this.data.pending = this.pending.filter(t => !this.same(t, target));
    await this.persist();
    if (!this.pending.length) return "All targets assessed";
    if (this.strategy === "targeted") return "Assessment recorded";
    return JSON.stringify(this.strategy === "free" ? this.pending : this.pending[0], null, 2);
  }

  dimensions(kind: Kind, input: Findings) {
    const rows: Dimension[] = [];
    for (const change of input.changes) {
      if (change.authorization) rows.push({ key: "authorization", name: "Change authorization", result: change.authorization, change });
    }
    for (const [key, name] of Object.entries(criteria[kind].dimensions)) {
      if (input.findings[key]) rows.push({ key, name, result: input.findings[key] });
    }
    for (const { contribution_id, target, assessment } of input.contributions) {
      rows.push({ key: contribution_id, name: "Contribution " + contribution_id + " to " + target, result: assessment });
    }
    return rows;
  }

  private worst(values: Verdict[]): Verdict {
    if (values.includes("FAIL")) return "FAIL";
    if (values.includes("PARTIAL")) return "PARTIAL";
    return "PASS";
  }

  private combined(rows: { verdict?: Verdict }[]) {
    const results = rows.flatMap(row => row.verdict ? [row.verdict] : []);
    return results.length ? this.worst(results) : undefined;
  }

  private aggregate(item: ReviewItem) {
    // A reviewer can report multiple changes. Compare one worst vote per reviewer and dimension.
    const columns = new Map<string, { name: string; votes: Verdict[] }>();
    for (const entry of item.contributions) {
      if (!entry.finished) continue;
      const votes = new Map<string, Verdict>();
      for (const { key, name, result } of this.dimensions(item.kind, entry.input)) {
        if (!columns.has(key)) columns.set(key, { name, votes: [] });
        votes.set(key, this.worst([votes.get(key) ?? "PASS", result.status]));
      }
      for (const [key, vote] of votes) columns.get(key)!.votes.push(vote);
    }
    const dimensions = Array.from(columns, ([key, column]) => ({
      key, name: column.name, verdict: this.worst(column.votes), disagreement: new Set(column.votes).size > 1,
    }));
    return { ...item, dimensions, verdict: this.combined(dimensions) };
  }

  get content() {
    const items = this.data.items.filter(item => item.contributions.length > 0).map(item => this.aggregate(item));
    if (!items.length) return;
    const sections = kinds.flatMap(kind => {
      const rows = items.filter(item => item.kind === kind);
      return rows.length ? [{ kind, verdict: this.combined(rows) }] : [];
    });
    return { items, sections, pending: this.pending, verdict: this.combined(sections) };
  }

  details() { return JSON.stringify(this.content ?? null, null, 2); }

  summary() {
    const report = this.content;
    const lines = ["Inspect the Review Report in Task View or discuss the findings here."];
    if (!report) return lines.concat("No assessments recorded.").join("\n");
    lines.push("Overall: " + report.verdict);
    for (const section of report.sections) {
      const rows = report.items.filter(i => i.kind === section.kind);
      const counts = ["PASS", "PARTIAL", "FAIL"].map(v => v + ": " + rows.filter(i => i.verdict === v).length);
      lines.push("\n" + criteria[section.kind].title + " — " + section.verdict + " · " + counts.join(" · "));
      for (const row of rows) {
        const issues = row.dimensions.filter(d => d.verdict !== "PASS").map(d => d.name + (d.disagreement ? " (disagreement)" : ""));
        if (issues.length) lines.push("  " + row.id + " " + row.verdict + ": " + issues.join(", "));
      }
    }
    return lines.join("\n");
  }

  private line(view: View, text: string, indent = 0) { view.body.addChild(new Text(text, indent, 0)); }

  render(theme: Theme) {
    const view = { theme, body: new Container() };
    const report = this.content!;
    this.line(view, theme.bold("Status legend"));
    this.line(view, [this.badge(view, "PASS"), this.badge(view, "PARTIAL"), this.badge(view, "FAIL")].join("   "));
    this.line(view, theme.fg("muted", "The worst result determines each verdict."));
    this.line(view, theme.bold("Overall verdict") + "  " + this.badge(view, report.verdict));
    if (report.pending.length) this.line(view, theme.fg("warning", "Pending assessments: " + report.pending.length));
    for (const section of report.sections) {
      this.line(view, "\n" + theme.fg("accent", theme.bold("━━  " + criteria[section.kind].title)) + "  " + this.badge(view, section.verdict));
      for (const item of report.items) if (item.kind === section.kind) this.entity(view, item);
    }
    return view.body;
  }

  private badge(view: View, verdict?: Verdict) {
    switch (verdict) {
      case "FAIL": return view.theme.fg("error", "! FAIL");
      case "PARTIAL": return view.theme.fg("warning", "○ PARTIAL");
      case "PASS": return view.theme.fg("success", "✓ PASS");
      default: return view.theme.fg("muted", "Pending");
    }
  }

  private field(view: View, label: string, value: string) { this.line(view, view.theme.fg("muted", label + ": ") + value, 6); }

  private change(view: View, change: Change) {
    this.field(view, "Change", change.description);
    this.field(view, "Reference", change.reference);
    this.field(view, "File operations", change.file_operation_ids.join(", ") || "None");
  }

  private showFinding(view: View, label: string, entry: Dimension) {
    this.line(view, label + "  " + this.badge(view, entry.result.status), 4);
    if (entry.change) this.change(view, entry.change);
    this.field(view, "Assessment", entry.result.assessment);
    if (entry.result.discrepancies) this.field(view, "Discrepancies", entry.result.discrepancies);
  }

  private entity(view: View, item: Item) {
    const theme = view.theme;
    if (item.kind !== "overall_scope") this.line(view, "\n" + theme.bold(item.id) + "  " + this.badge(view, item.verdict));
    const reviewers = item.contributions.map(c => ({
      ...c, label: c.strategy + theme.fg("muted", " · " + c.occurrence.slice(0, 8)), rows: this.dimensions(item.kind, c.input),
    }));
    for (const group of item.dimensions) {
      const flag = group.disagreement ? theme.fg("warning", "  ·  Disagreement") : "";
      this.line(view, theme.bold(group.name) + "  " + this.badge(view, group.verdict) + flag, 2);
      for (const reviewer of reviewers.filter(r => r.finished)) {
        for (const row of reviewer.rows) if (row.key === group.key) this.showFinding(view, reviewer.label, row);
      }
    }
    this.line(view, theme.bold("Investigation and evidence"), 2);
    for (const { label, finished, rows, input } of reviewers) {
      this.line(view, label + (finished ? "" : theme.fg("muted", " · Pending")), 4);
      if (!finished) {
        rows.forEach(row => this.showFinding(view, row.name, row));
        for (const change of input.changes) if (!change.authorization) this.change(view, change);
      }
      if (input.investigation) this.field(view, "Investigation", input.investigation);
      if (!input.evidence.length) this.field(view, "Evidence", "None cited");
      for (const evidence of input.evidence) {
        this.line(view, theme.bold(evidence.file) + theme.fg("muted", " · " + evidence.reference), 6);
        this.line(view, evidence.observation, 8);
      }
    }
  }
}

class ReadReview extends ArtifactTool<typeof empty> {
  readonly scope = "READ";
  readonly parameters = empty;
  readonly description = new TextPrompt("Read all review contributions and aggregate verdicts.").register("lightweight.review.read");

  run(ctx: ToolContext, input: Static<typeof empty>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.details();
  }
}

class AssessFileImplementation extends ArtifactTool<typeof assessments.file_implementation> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.file_implementation;
  readonly description = new TextPrompt(
    "Check this file operation, its declared change and each contribution to architectural decisions. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_file_implementation");

  run(ctx: ToolContext, input: Static<typeof assessments.file_implementation>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "file_implementation", id: input.id }, input.edit);
  }
}

class AssessFileScope extends ArtifactTool<typeof assessments.file_scope> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.file_scope;
  readonly description = new TextPrompt(
    "Inventory changes individually. Link supporting file operation IDs, if any, and assess authorization per change. Assess each scope dimension. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_file_scope");

  run(ctx: ToolContext, input: Static<typeof assessments.file_scope>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "file_scope", id: input.id }, input.edit);
  }
}

class AssessRequirement extends ArtifactTool<typeof assessments.requirement> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.requirement;
  readonly description = new TextPrompt(
    "Check fulfillment, observable behavior and fidelity to the original owner's intent. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_requirement");

  run(ctx: ToolContext, input: Static<typeof assessments.requirement>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "requirement", id: input.id }, input.edit);
  }
}

class AssessOpenDecision extends ArtifactTool<typeof assessments.open_decision> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.open_decision;
  readonly description = new TextPrompt(
    "Check the approved resolution across applicable execution paths and identify unauthorized reinterpretation. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_open_decision");

  run(ctx: ToolContext, input: Static<typeof assessments.open_decision>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "open_decision", id: input.id }, input.edit);
  }
}

class AssessArchitecturalDecision extends ArtifactTool<typeof assessments.architectural_decision> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.architectural_decision;
  readonly description = new TextPrompt(
    "Check the actual mechanism, operation, effects and each declared contribution against the approved decision. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_architectural_decision");

  run(ctx: ToolContext, input: Static<typeof assessments.architectural_decision>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "architectural_decision", id: input.id }, input.edit);
  }
}

class AssessPlanStep extends ArtifactTool<typeof assessments.plan_step> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.plan_step;
  readonly description = new TextPrompt(
    "Check completion, instruction adherence and whether the implementation satisfies the expected verification outcomes, not test execution. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_plan_step");

  run(ctx: ToolContext, input: Static<typeof assessments.plan_step>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "plan_step", id: input.id }, input.edit);
  }
}

class AssessOverallScope extends ArtifactTool<typeof assessments.overall_scope> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = assessments.overall_scope;
  readonly description = new TextPrompt(
    "Search the whole implementation for undeclared files, cross-cutting unauthorized behavior and otherwise unattributed scope expansion. Submit one edit per call using the target ID.",
  ).register("lightweight.review.assess_overall_scope");

  run(ctx: ToolContext, input: Static<typeof assessments.overall_scope>) {
    if (!Check(this.parameters, input)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.edit(ctx.task.position[1], { kind: "overall_scope", id: input.id }, input.edit);
  }
}

class FinishAssessment extends ArtifactTool<typeof finish> {
  override readonly agentOnly = true;
  readonly scope = "WRITE";
  readonly parameters = finish;
  readonly description = new TextPrompt(
    "Validate and finish one assessment after all applicable findings have been recorded.",
  ).register("lightweight.review.finish");

  run(ctx: ToolContext, target: Target) {
    if (!Check(this.parameters, target)) throw new Error("Invalid submission: " + this.description.static);
    const report: ReviewReport = ctx.artifacts.get("review");
    return report.finish(ctx.task.position[1], target);
  }
}
