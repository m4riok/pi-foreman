import { Type, type Static } from "typebox";
import type { Context, Features, OwnerAction } from "../../api.ts";
import { amendment } from "./coding.ts";
import { empty, ids, investigationSettings, investigationTools, launchCheck, selection, text, tool } from "./tools.ts";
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
  revisions: Array<{ changes: Proposal[]; disposition: string }>;
  proposals: Proposal[];
  rejected: Array<Decision | Declaration>;
}
export function initialPlanning(): Planning {
  return { book: { confirmed: false, requirements: [], choices: [], decisions: [], files: [], compatibilityDue: false, assessments: [] },
    revisions: [], proposals: [], rejected: [] };
}
export const detail = (value: unknown) => JSON.stringify(value, null, 2);
export const at = (ctx: Context<unknown>, name: string) => ctx.step.endsWith(`/${name}`);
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

export function invalidate(book: Questionnaire, decisions: string[], files: string[]) {
  for (const id of decisions) {
    const item = byId(book.decisions, id);
    if (active(item) && !outstanding(item)) item.status = "REEXAMINATION_REQUIRED";
    for (const choice of book.choices) {
      if (choice.decision === id && choice.status === "RESOLVED_BY_MODEL") choice.status = "OPEN";
    }
  }
  for (const id of files) byId(book.files, id);
  for (const file of book.files) {
    if (active(file) && !outstanding(file) && (files.includes(file.id) || file.decisions.some(id => decisions.includes(id)))) {
      file.status = "REEXAMINATION_REQUIRED";
    }
  }
}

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

function decide(state: Planning, disposition: string) {
  const { book, proposals } = state;
  state.revisions.push(structuredClone({ changes: proposals, disposition }));
  if (disposition === "approve") {
    for (const { id, proposed, decisions, files } of proposals) {
      if (proposed) replace(book.requirements, proposed);
      else book.requirements = book.requirements.filter(r => r.id !== id);
      invalidate(book, decisions, files);
    }
    book.compatibilityDue = true;
  }
  state.proposals = [];
  return { message: `Requirement revision: ${disposition}` };
}

export function revise<T extends Examined>(records: T[], item: Omit<T, keyof Examined> & { id: string }): void {
  const old = records.find(r => r.id === item.id);
  if (old?.status === "REJECTED") throw new Error(`Rejected record retained: ${item.id}. Use a new ID.`);
  replace(records, { ...item, status: old && old.status !== "PENDING" ? "REEXAMINATION_REQUIRED" : "PENDING" } as T);
}

function editing(ctx: Context<Planning>) {
  return !["discussion", "requirements", "confirmation", "choices", "architecture", "files", "approval"].some(name => at(ctx, name));
}
function canEdit(ctx: Context<Planning>, name: string) {
  return !ctx.state.proposals.length && (editing(ctx) || at(ctx, name));
}

export function questionnairePages(state: Planning) {
  const {book} = state;
  const files = book.files.filter(active);
  const decisions = book.decisions.filter(active).map(decision => [
    `Decision ${decision.id}`, detail({ decision, files: files.filter(file => file.decisions.includes(decision.id)) }),
  ]);
  return {
    Requirements: detail(book.requirements), Choices: detail(book.choices),
    ...Object.fromEntries(decisions), Files: detail(files),
    Rejected: detail(state.rejected), "Requirement history": detail(state.revisions),
    Compatibility: detail(book.assessments),
  };
}

export function planningFeatures(): Features<Planning> {
  const actions: Record<string, OwnerAction<Planning>> = {};
  const choices = { approve: "Approve", reject: "Reject", revise: "Request revision" };
  for (const [id, label] of Object.entries(choices)) {
    actions[id] = { label, panelOnly: true, available: ctx => !!ctx.state.proposals.length,
      run: ctx => decide(ctx.state, id) };
  }
  return {
    prompts: planningPrompts, settings: investigationSettings, actions,
    display: ({state}) => questionnairePages(state),
    selection: (ctx, original, call) => call && launchCheck(ctx, call.name)
      ? [call.name] : selection(investigationTools(ctx)!, [...original, ...ctx.activeTools]),
    guidance(ctx) {
      return [ctx.prompt("delegation"), ctx.phase === amendment && ctx.prompt("amendment"),
        ctx.state.book.compatibilityDue && ctx.prompt("compatibility")].filter(Boolean).join("\n");
    },
    decision: ({state}) => state.proposals.length ? {
      title: "Requirement revisions", text: detail(state.proposals), choices,
    } : undefined,
    tools: {
      foreman_requirements: tool(planningPrompts.requirements, Type.Object({ items: Type.Array(requirement) }), (ctx, {items}) => {
        for (const r of items) replace(ctx.state.book.requirements, r);
        return {};
      }, ctx => at(ctx, "requirements") && !ctx.state.book.confirmed),
      foreman_revise_requirements: tool(planningPrompts.revisions, Type.Object({ changes: Type.Array(proposal, { minItems: 1 }) }), (ctx, {changes}) => {
        ctx.state.proposals = changes.map(change => propose(ctx.state.book, change));
        return {};
      }, ctx => ctx.state.book.confirmed && !ctx.state.proposals.length && !at(ctx, "approval")),
      foreman_choices: tool(planningPrompts.choices, Type.Object({ items: Type.Array(choice) }), (ctx, {items}) => {
        for (const item of items) replace(ctx.state.book.choices, { id: item.id, question: item.question, status: "OPEN" });
        return {};
      }, ctx => canEdit(ctx, "choices")),
      foreman_resolve: tool("Update previously recorded choices. Record explicit owner answers, or link proposed solutions to decisions.", Type.Object({ items: Type.Array(resolution) }), (ctx, {items}) => {
        const { book } = ctx.state;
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
        return {};
      }, ctx => canEdit(ctx, "choices") || canEdit(ctx, "architecture") || canEdit(ctx, "files")),
      foreman_decisions: tool(planningPrompts.architecture, Type.Object({ items: Type.Array(decision) }), (ctx, {items}) => {
        const {book} = ctx.state;
        for (const item of items) {
          for (const id of item.requirements) byId(book.requirements, id);
          revise(book.decisions, item);
          invalidate(book, [item.id], []);
        }
        if (editing(ctx)) book.compatibilityDue = true;
        return {};
      }, ctx => canEdit(ctx, "architecture")),
      foreman_files: tool(planningPrompts.files, Type.Object({ items: Type.Array(file) }), (ctx, {items}) => {
        const {book} = ctx.state;
        for (const item of items) {
          if (item.operation === "rename" && !item.destination) throw new Error(`Missing destination for ${item.path}`);
          for (const id of item.requirements) byId(book.requirements, id);
          for (const id of item.decisions) byId(book.decisions, id);
          revise(book.files, item);
        }
        if (editing(ctx)) book.compatibilityDue = true;
        return {};
      }, ctx => canEdit(ctx, "files")),
      foreman_compatibility: tool(planningPrompts.compatibility, Type.Object({ findings: text, decisions: ids, files: ids, reopen: ids }), (ctx, input) => {
        const {book} = ctx.state;
        invalidate(book, input.decisions, input.files);
        for (const id of input.reopen) byId(book.choices, id).status = "OPEN";
        book.assessments.push(input.findings);
        book.compatibilityDue = false;
        return {};
      }, ctx => editing(ctx) && !ctx.state.proposals.length),
      foreman_questionnaire: tool("Read the current questionnaire, rejected records and requirement history.", empty,
        ({state}) => ({ message: detail({ questionnaire: state.book, history: state.revisions, rejected: state.rejected }) })),
    },
  };
}
