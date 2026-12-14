import type { Context, Guide, Registration, Step } from "../../api.ts";
import { amendment, planning, stage } from "./coding.ts";
import { active, detail, invalidate, outstanding, type Planning } from "./questionnaire.ts";

export function deficiencies(state: Planning): string[] {
  const { book } = state;
  const issues: string[] = [];
  if (!book.confirmed || state.proposals.length) issues.push("Requirements awaiting owner decision");
  if (book.compatibilityDue) issues.push("Compatibility assessment required");
  for (const choice of book.choices) {
    if (choice.status !== "RESOLVED_BY_OWNER" && choice.status !== "RESOLVED_BY_MODEL") issues.push(`${choice.id}: ${choice.status}`);
  }
  for (const item of [...book.decisions, ...book.files].filter(active)) {
    if (item.status !== "JUSTIFIED") issues.push(`${item.id}: ${item.status}`);
    for (const id of item.requirements) {
      if (!book.requirements.some(r => r.id === id)) issues.push(`${item.id}: missing requirement ${id}`);
    }
  }
  for (const file of book.files.filter(active)) {
    for (const id of file.decisions) {
      if (!book.decisions.some(d => d.id === id && active(d))) issues.push(`${file.id}: missing decision ${id}`);
    }
  }
  return issues;
}

function guide(kind: "decisions" | "files"): Guide<Planning> {
  const architecture = kind === "decisions";
  return {
    current(ctx) {
      const { book } = ctx.state;
      if (!architecture && book.decisions.some(outstanding)) return;
      const item = book[kind].find(outstanding);
      if (!item) return;
      const linked = architecture ? book.files.filter(f => active(f) && f.decisions.includes(item.id))
        : book.decisions.filter(d => "decisions" in item && item.decisions.includes(d.id));
      const prompt = ctx.prompt(architecture ? "decisions" : "declarations");
      const format = "status: JUSTIFIED | CONSULTATION_REQUIRED | REJECTED; reason: string; crossCheck: string";
      return { id: item.id, instructions: `${prompt}\n${format}\n${detail({ item, linked })}` };
    },
    submit({state}, current, {status, reason, crossCheck}) {
      const {book} = state;
      if (state.proposals.length) throw new Error("Pending requirement changes");
      if (status !== "JUSTIFIED" && status !== "CONSULTATION_REQUIRED" && status !== "REJECTED") {
        throw new Error("Expected JUSTIFIED, CONSULTATION_REQUIRED or REJECTED");
      }
      if (typeof reason !== "string" || !reason.trim() || typeof crossCheck !== "string" || !crossCheck.trim()) {
        throw new Error("Provide the reason and the two-way crossCheck for this item");
      }
      const item = book[kind].find(r => r.id === current.id)!;
      item.status = status;
      item.reason = reason;
      item.crossCheck = crossCheck;
      if (status === "REJECTED") {
        state.rejected.push(structuredClone(item));
        if (architecture) invalidate(book, [item.id], []);
      }
      if (architecture) {
        for (const choice of book.choices) {
          if (choice.decision !== item.id || choice.status !== "PROPOSED") continue;
          choice.status = status === "JUSTIFIED" ? "RESOLVED_BY_MODEL" : status === "REJECTED" ? "OPEN" : status;
        }
      }
    },
  };
}

/** Common approval and revision loop. Grouping and routing belong to the workflow. */
export function registerPlanningStep<S extends Planning>(api: Registration, phase: string, key: string,
  step: Omit<Step<S>, "phase">) {
  const { advance } = step;
  api.step<S>(stage(phase, key), {
    ...step, phase, outcomes: phase === amendment ? [...step.outcomes, "abandon"] : step.outcomes,
    advance: advance && (ctx => ctx.state.proposals.length ? { message: "Awaiting requirement decision" } : advance(ctx)),
  });
}

export function registerExaminations(api: Registration, phase: string) {
  const add = (name: string, step: Omit<Step<Planning>, "phase">) => registerPlanningStep(api, phase, name, step);
  add("discussion", {
    name: "Discussion", outcomes: ["collect", "revise"], guidance: ctx => ctx.prompt("discussion"),
    advance: () => ({ outcome: phase === planning ? "collect" : "revise" }),
  });
  add("requirements", {
    name: "Architectural user requirements", outcomes: ["confirm"], guidance: ctx => ctx.prompt("requirements"),
    advance: ctx => ctx.state.book.requirements.length ? { outcome: "confirm" } : { message: "Record the owner's requirements" },
  });
  add("confirmation", {
    name: "Confirm requirements", outcomes: ["confirmed", "changes"],
    decision: ({state}) => ({ title: "Confirm the complete set of requirements", text: detail(state.book.requirements),
      choices: { confirm: "Confirm requirements", changes: "Request changes" } }),
    actions: {
      confirm: { label: "Confirm requirements", panelOnly: true, run({state}) {
        const changes = state.book.requirements.map(r => ({ id: r.id, proposed: structuredClone(r), reason: "Initial confirmation", decisions: [], files: [] }));
        state.revisions.push({ changes, disposition: "approve" });
        state.book.confirmed = true;
        return { outcome: "confirmed" };
      } },
      changes: { label: "Request changes", panelOnly: true, run: () => ({ outcome: "changes" }) },
    },
  });
  for (const key of ["choices", "architecture", "files"]) {
    add(key, { name: key, outcomes: ["collected"], guidance: ctx => ctx.prompt(key), advance: () => ({ outcome: "collected" }) });
  }
  add("decisions", {
    name: "Architectural justification", outcomes: ["examined"], guide: guide("decisions"), advance: () => ({ outcome: "examined" }),
  });
  add("declarations", {
    name: "File justification", outcomes: ["examined", "discovered"], guide: guide("files"),
    advance: ({state}) => ({ outcome: state.book.decisions.some(outstanding) ? "discovered" : "examined" }),
  });
  const issues = (ctx: Context<Planning>) => deficiencies(ctx.state).join("\n");
  add("settle", {
    name: "Settlement", outcomes: ["consult", "ready"], guidance: ctx => `${ctx.prompt("settle")}\n${issues(ctx)}`,
    advance: ctx => ({ outcome: issues(ctx) ? "consult" : "ready" }),
  });
  add("consult", {
    name: "Consultation and revision", outcomes: ["revised"], guidance: ctx => `${ctx.prompt("consult")}\n${issues(ctx)}`,
    advance: ctx => ctx.state.book.compatibilityDue ? { message: ctx.prompt("compatibility") } : { outcome: "revised" },
  });
}
