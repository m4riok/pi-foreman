import { isDeepStrictEqual } from "node:util";
import { Type, type Static } from "typebox";
import { Artifact, type Context, type OwnerAction, type Step } from "../../api.ts";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { ImplementationPlan, Plan } from "./artifacts.ts";
import { questionnaireView } from "./artifact-views.ts";
import { deficiencies } from "./examination.ts";
import { empty, ids, readOnly, selection, text, tool } from "./tools.ts";
import { planningPrompts } from "./prompts.ts";

const source = Type.Union([Type.Object({ quote: text }), Type.Object({ document: text })]);
const requirement = Type.Object({ id: text, interpretation: text, source });
const proposal = Type.Object({ id: text, proposed: Type.Union([requirement, Type.Null()]), reason: text,
  decisions: ids, files: ids });
const choice = Type.Object({ id: text, question: text });
const decision = Type.Object({ id: text, title: text, requirements: ids, how: text, reuseOrChange: text,
  trigger: text, order: text, effects: text, necessity: text, tradeoffs: text, fallback: Type.Optional(text) });
const file = Type.Object({ id: text, path: text, operation: Type.Union(["create", "modify", "rename", "delete"].map(v => Type.Literal(v))),
  destination: Type.Optional(text), change: text, purpose: text, requirements: ids, decisions: ids });
const resolution = Type.Object({ id: text, status: Type.Union([Type.Literal("OPEN"), Type.Literal("PROPOSED"),
  Type.Literal("CONSULTATION_REQUIRED"), Type.Literal("RESOLVED_BY_OWNER")]),
  decision: Type.Optional(text), answer: Type.Optional(text) });
export type Requirement = Static<typeof requirement>;
type Proposal = Static<typeof proposal> & { previous?: Requirement };
export type Choice = Static<typeof choice> & {
  status: Static<typeof resolution>["status"] | "RESOLVED_BY_MODEL";
  decision?: string; answer?: string;
};
export interface Examined {
  id: string;
  status: "PENDING" | "JUSTIFIED" | "REJECTED" | "CONSULTATION_REQUIRED" | "REEXAMINATION_REQUIRED";
  reason?: string;
  crossCheck?: string;
}
export type Decision = Static<typeof decision> & Examined;
export type Declaration = Static<typeof file> & Examined;
export interface Questionnaire {
  confirmed: boolean;
  requirements: Requirement[];
  choices: Choice[];
  decisions: Decision[];
  files: Declaration[];
  compatibilityDue: boolean;
  assessments: string[];
}
export interface Planning {
  book: Questionnaire;
  plan?: Plan;
  progress: Record<string, boolean>;
  proposals: Proposal[];
  rejected: Array<Decision | Declaration>;
}
export function initialPlanning(): Planning {
  return { book: { confirmed: false, requirements: [], choices: [], decisions: [], files: [], compatibilityDue: false, assessments: [] },
    progress: {}, proposals: [], rejected: [] };
}
export const detail = (value: unknown) => JSON.stringify(value, null, 2);
export const at = (ctx: Context<unknown>, name: string) => ctx.step?.endsWith(`/${name}`) === true;
export const outstanding = (r: Examined) => r.status === "PENDING" || r.status === "REEXAMINATION_REQUIRED";
export const active = (r: Examined) => r.status !== "REJECTED";
export function byId<T extends { id: string }>(list: T[], id: string): T {
  const item = list.find(r => r.id === id);
  if (!item) throw new Error(`Unknown record: ${id}`);
  return item;
}
function replace<T extends { id: string }>(list: T[], record: T) {
  const index = list.findIndex(r => r.id === record.id);
  if (index < 0) list.push(record);
  else list[index] = record;
}

export class QuestionnaireArtifact extends Artifact<Planning> {
  readonly label = "Questionnaire";
  readonly description = "Requirements, open questions, architectural decisions and proposed file operations with their justifications.";
  book!: Questionnaire;
  proposals!: Proposal[];
  rejected!: Planning["rejected"];

  load(state: Planning) {
    this.book = structuredClone(state.book);
    this.proposals = structuredClone(state.proposals);
    this.rejected = structuredClone(state.rejected);
  }
  save(state: Planning) {
    state.book = this.book;
    state.proposals = this.proposals;
    state.rejected = this.rejected;
  }
  get content() {
    const { requirements, choices, decisions, files, assessments } = this.book;
    return requirements.length || choices.length || decisions.length || files.length || assessments.length ? this.book : undefined;
  }
  render(theme: Theme) { return questionnaireView(this.book, theme); }
  complete() { return !deficiencies(this).length; }

  addRequirement(item: Requirement) {
    replace(this.book.requirements, item);
  }
  propose(changes: Static<typeof proposal>[]) {
    this.proposals = changes.map(change => propose(this.book, change));
  }
  decide(disposition: string) {
    const { book, proposals } = this;
    if (disposition === "approve") {
      for (const { id, proposed, decisions, files } of proposals) {
        if (isDeepStrictEqual(proposed, book.requirements.find(r => r.id === id))) continue;
        if (proposed) this.addRequirement(proposed);
        else book.requirements = book.requirements.filter(r => r.id !== id);
        this.invalidate(decisions, files, [id]);
      }
      book.compatibilityDue = true;
    }
    this.proposals = [];
  }
  invalidate(decisions: string[], files: string[], requirements: string[] = []) {
    const { book } = this;
    const affected = new Set(files);
    for (const id of decisions) {
      const item = byId(book.decisions, id);
      if (active(item) && !outstanding(item)) item.status = "REEXAMINATION_REQUIRED";
      for (const choice of book.choices) {
        if (choice.decision === id && choice.status === "RESOLVED_BY_MODEL") choice.status = "OPEN";
      }
    }
    for (const id of files) byId(book.files, id);
    for (const file of book.files) {
      if (!active(file) || (!affected.has(file.id) && !file.decisions.some(id => decisions.includes(id)))) continue;
      affected.add(file.id);
      if (!outstanding(file)) file.status = "REEXAMINATION_REQUIRED";
    }
    const plan = this.artifacts.find<ImplementationPlan>("plan");
    if (plan?.content) {
      plan.invalidate(requirements, decisions, affected);
      this.artifacts.save(plan);
    }
  }
}

export const questionnaire = (ctx: Context<unknown>) => ctx.artifacts.get<QuestionnaireArtifact>("questionnaire");
export const pending = (ctx: Context<unknown>) => !!ctx.artifacts.find<QuestionnaireArtifact>("questionnaire")?.proposals.length;

function propose(book: Questionnaire, change: Static<typeof proposal>): Proposal {
  const previous = book.requirements.find(r => r.id === change.id);
  if (change.proposed ? change.id !== change.proposed.id : !previous) throw new Error(`Invalid revision: ${change.id}`);
  const linked = (records: (Decision | Declaration)[]) => records.filter(r => active(r) && r.requirements.includes(change.id)).map(r => r.id);
  const decisions = [...new Set([...change.decisions, ...linked(book.decisions)])];
  const indirect = book.files.filter(f => active(f) && f.decisions.some(id => decisions.includes(id))).map(f => f.id);
  const files = [...new Set([...change.files, ...linked(book.files), ...indirect])];
  for (const id of decisions) byId(book.decisions, id);
  for (const id of files) byId(book.files, id);
  return { ...change, previous, decisions, files };
}

export function revise<T extends Examined>(records: T[], item: Omit<T, keyof Examined> & { id: string }): boolean {
  const old = records.find(r => r.id === item.id);
  if (old?.status === "REJECTED") throw new Error(`Rejected record retained: ${item.id}. Use a new ID.`);
  if (old) {
    const { status, reason, crossCheck, ...fields } = old;
    if (isDeepStrictEqual(fields, item)) return false;
  }
  replace(records, { ...item, status: old && old.status !== "PENDING" ? "REEXAMINATION_REQUIRED" : "PENDING" } as T);
  return true;
}

function editing(ctx: Context<Planning>) {
  return !["discussion", "requirements", "confirmation", "choices", "architecture", "files"].some(name => at(ctx, name));
}
function canEdit(ctx: Context<Planning>, name: string) {
  return !pending(ctx) && (editing(ctx) || at(ctx, name));
}

export function planningFeatures(): Pick<Step<Planning>, "actions" | "selection" | "workerTools" | "decision" | "tools" | "settings"> {
  const actions: Record<string, OwnerAction<Planning>> = {};
  const choices = { approve: "Approve", reject: "Reject", revise: "Request revision" };
  for (const [id, label] of Object.entries(choices)) {
    actions[id] = { label, panelOnly: true, available: pending, run(ctx) {
      const doc = questionnaire(ctx);
      doc.decide(id);
      ctx.artifacts.save(doc);
      return { message: `Requirement revision: ${id}` };
    } };
  }
  return {
    actions, settings: { planningTools: { label: "Planning tools", initial: readOnly, tools: true } },
    selection: (ctx, original) => selection(ctx.settings.planningTools as string[], [...original, ...ctx.activeTools]),
    workerTools: ctx => [...ctx.settings.planningTools as string[], "subagent"],
    decision: ctx => pending(ctx) ? {
      title: "Requirement revisions", text: detail(questionnaire(ctx).proposals), choices,
    } : undefined,
    tools: {
      foreman_requirements: tool(planningPrompts.requirements, Type.Object({ items: Type.Array(requirement) }), (ctx, {items}) => {
        const doc = questionnaire(ctx);
        for (const r of items) doc.addRequirement(r);
        ctx.artifacts.save(doc);
        return {};
      }, ctx => at(ctx, "requirements") && !questionnaire(ctx).book.confirmed),
      foreman_revise_requirements: tool(planningPrompts.revisions, Type.Object({ changes: Type.Array(proposal, { minItems: 1 }) }), (ctx, {changes}) => {
        const doc = questionnaire(ctx);
        doc.propose(changes);
        ctx.artifacts.save(doc);
        return {};
      }, ctx => !!ctx.artifacts.find<QuestionnaireArtifact>("questionnaire")?.book.confirmed && !pending(ctx)),
      foreman_choices: tool(planningPrompts.choices, Type.Object({ items: Type.Array(choice) }), (ctx, {items}) => {
        const doc = questionnaire(ctx);
        for (const item of items) replace(doc.book.choices, { id: item.id, question: item.question, status: "OPEN" });
        ctx.artifacts.save(doc);
        return {};
      }, ctx => canEdit(ctx, "choices")),
      foreman_resolve: tool("Update previously recorded choices. Record explicit owner answers, or link proposed solutions to decisions.", Type.Object({ items: Type.Array(resolution) }), (ctx, {items}) => {
        const doc = questionnaire(ctx);
        const { book } = doc;
        for (const item of items) {
          const original = byId(book.choices, item.id);
          const updated: Choice = { question: original.question, id: item.id, status: item.status, answer: item.answer, decision: item.decision };
          if (item.status === "RESOLVED_BY_OWNER" && !item.answer) throw new Error(`Missing owner answer: ${item.id}`);
          if (item.status === "PROPOSED") {
            if (!item.decision) throw new Error(`Missing solution for ${item.id}`);
            const linked = byId(book.decisions, item.decision);
            if (!active(linked)) throw new Error(`Rejected solution: ${linked.id}`);
            if (linked.status === "JUSTIFIED") updated.status = "RESOLVED_BY_MODEL";
          }
          replace(book.choices, updated);
        }
        ctx.artifacts.save(doc);
        return {};
      }, ctx => canEdit(ctx, "choices") || canEdit(ctx, "architecture") || canEdit(ctx, "files")),
      foreman_decisions: tool(planningPrompts.architecture, Type.Object({ items: Type.Array(decision) }), (ctx, {items}) => {
        const doc = questionnaire(ctx);
        const { book } = doc;
        for (const item of items) {
          for (const id of item.requirements) byId(book.requirements, id);
          if (revise(book.decisions, item)) doc.invalidate([item.id], []);
        }
        if (editing(ctx)) book.compatibilityDue = true;
        ctx.artifacts.save(doc);
        return {};
      }, ctx => canEdit(ctx, "architecture")),
      foreman_files: tool(planningPrompts.files, Type.Object({ items: Type.Array(file) }), (ctx, {items}) => {
        const doc = questionnaire(ctx);
        const { book } = doc;
        for (const item of items) {
          if (item.operation === "rename" && !item.destination) throw new Error(`Missing destination for ${item.path}`);
          for (const id of item.requirements) byId(book.requirements, id);
          for (const id of item.decisions) byId(book.decisions, id);
          if (revise(book.files, item)) doc.invalidate([], [item.id]);
        }
        if (editing(ctx)) book.compatibilityDue = true;
        ctx.artifacts.save(doc);
        return {};
      }, ctx => canEdit(ctx, "files")),
      foreman_compatibility: tool(planningPrompts.compatibility, Type.Object({ findings: text, decisions: ids, files: ids, reopen: ids }), (ctx, input) => {
        const doc = questionnaire(ctx);
        const { book } = doc;
        doc.invalidate(input.decisions, input.files);
        for (const id of input.reopen) byId(book.choices, id).status = "OPEN";
        book.assessments.push(input.findings);
        book.compatibilityDue = false;
        ctx.artifacts.save(doc);
        return {};
      }, ctx => editing(ctx) && !pending(ctx)),
      foreman_questionnaire: tool("Read the current questionnaire, rejected records.", empty,
        ctx => {
          const { book, rejected } = questionnaire(ctx);
          return { message: detail({ questionnaire: book, rejected }) };
        }, ctx => !!ctx.artifacts.find("questionnaire")),
    },
  };
}
