import { isDeepStrictEqual } from "node:util";
import { Type } from "typebox";
import type { Context, OwnerAction, Registration } from "../../api.ts";
import { registerApproval } from "./approval.ts";
import { registerPlan, type Draft } from "./artifacts.ts";
import { amendment } from "./coding.ts";
import { registerExaminations } from "./examination.ts";
import { detail, planningFeatures } from "./questionnaire.ts";
import { text, tool } from "./tools.ts";

function restoreApproved(state: Draft) {
  const approved = state.approvals.at(-1)!;
  state.book = structuredClone(approved.book);
  state.plan = structuredClone(approved.plan);
  state.prd = approved.prd;
  state.shelved = false;
  state.proposals = [];
  delete state.impact;
}

export const amend: OwnerAction<Draft> = {
  label: "Activate Amendment Mode",
  run({state}) {
    restoreApproved(state);
    state.book.compatibilityDue = true;
    return { outcome: "amend" };
  },
};

export function changes(state: Draft) {
  const old = state.approvals.at(-1)!.plan.steps;
  const next = state.plan!.steps;
  const ids = new Set([...old, ...next].map(step => step.id));
  return [...ids].map(id => {
    const before = old.find(s => s.id === id);
    const after = next.find(s => s.id === id);
    const impact = state.impact?.steps.find(s => s.id === id);
    const done = state.progress[id] === true;
    const change = !before ? "new" : !after ? "removed" : !isDeepStrictEqual(before, after) ? "revised"
      : done && impact?.reopen ? "reopened" : "unchanged";
    return { id, change, reason: impact?.reason, previouslyDone: done, complete: change === "unchanged" && done };
  });
}

function missingImpact(state: Draft) {
  if (!state.impact) return ["Record the amendment discovery, rationale and impact"];
  if (!state.plan) return [];
  return changes(state).filter(s => s.change !== "unchanged" && !s.reason).map(s => `${s.id}: explain why ${s.change}`);
}

export function registerAmendment(api: Registration, needsPrd: (ctx: Context<Draft>) => boolean) {
  const shared = planningFeatures();
  api.phase<Draft>(amendment, {
    ...shared, name: "Amendment",
    actions: { ...shared.actions, abandon_amendment: {
      label: "Abandon amendment", run({state}) {
        restoreApproved(state);
        state.dispositions.push({ action: "amendment abandoned", at: new Date().toISOString() });
        return { outcome: "abandon" };
      },
    } },
    tools: { ...shared.tools, foreman_impact: tool("Explain this amendment, including changes to mechanisms, requirements, assumptions, files, purposes and previously completed steps. Mark reopen only for indirect additional work.",
      Type.Object({ discovery: text, insufficiency: text, mechanisms: text, affected: text, completedWork: text,
        steps: Type.Array(Type.Object({ id: text, reason: text, reopen: Type.Boolean() })) }),
      ({state}, impact) => { state.impact = impact; return {}; }, ctx => ctx.step !== `${amendment}/approval`) },
  });
  registerExaminations(api, amendment);
  registerPlan(api, amendment, needsPrd, missingImpact);
  registerApproval(api, needsPrd, {
    phase: amendment,
    report: state => ["Previously approved", detail(state.approvals.at(-1)), "Amendment justification", detail(state.impact),
      "Progress impact", detail(changes(state))].join("\n"),
    progress(state) {
      const issues = missingImpact(state);
      if (issues.length) throw new Error(issues.join("\n"));
      return Object.fromEntries(changes(state).filter(s => s.change !== "removed").map(s => [s.id, s.complete]));
    },
  });
}
