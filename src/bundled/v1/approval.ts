import type { Context, Registration } from "../../api.ts";
import { coverage, report, type Draft, type Revision } from "./artifacts.ts";
import { planning } from "./coding.ts";
import { registerPlanningStep } from "./examination.ts";
import { empty, tool } from "./tools.ts";

export function approve(state: Draft, progress: Record<string, boolean>): Revision {
  const at = new Date().toISOString();
  const revision = structuredClone({ book: state.book, plan: state.plan!, prd: state.prd, approvedAt: at, progress, justification: state.impact });
  delete state.impact;
  const prior = state.approvals.at(-1);
  if (prior) prior.progress = structuredClone(state.progress);
  state.approvals.push(revision);
  state.dispositions.push({ action: "approved", at });
  state.progress = progress;
  return revision;
}

export function requestChanges(state: Draft) {
  state.book.compatibilityDue = true;
  state.shelved = false;
  state.dispositions.push({ action: "changes", at: new Date().toISOString() });
  return { outcome: "changes" };
}

export function registerApproval(api: Registration, needsPrd: (ctx: Context<Draft>) => boolean,
  revision?: { phase: string; report: (state: Draft) => string; progress: (state: Draft) => Record<string, boolean> }) {
  registerPlanningStep<Draft>(api, revision?.phase ?? planning, "approval", {
    name: "Implementation approval", outcomes: ["approved", "changes", "shelved"],
    prompts: { reconsider: "Do not resubmit a shelved proposal unless the owner requests reconsideration. Resubmit unchanged or return to discussion as requested. Fresh approval is required." },
    guidance: ctx => ctx.state.shelved ? ctx.prompt("reconsider") : "",
    decision: ctx => ctx.state.shelved ? undefined : {
      title: revision ? "Amendment approval" : "Implementation approval",
      text: revision ? `${revision.report(ctx.state)}\n\nProposed scope\n${report(ctx)}` : report(ctx), optionalReason: "shelve",
      choices: { authorize: "Approve", feedback: "Request changes", shelve: "Reject" },
    },
    actions: {
      authorize: { label: "Approve", panelOnly: true, available: ctx => !ctx.state.shelved, run(ctx) {
        const issues = coverage(ctx.state, needsPrd(ctx));
        if (issues.length) throw new Error(issues.join("\n"));
        approve(ctx.state, revision ? revision.progress(ctx.state) : Object.fromEntries(ctx.state.plan!.steps.map(step => [step.id, false])));
        return { outcome: "approved" };
      } },
      feedback: { label: "Request changes", panelOnly: true, run: ctx => requestChanges(ctx.state) },
      shelve: { label: "Reject", panelOnly: true, run({state}, input) {
        state.shelved = true;
        state.dispositions.push({ action: "rejected", reason: input.reason as string | undefined, at: new Date().toISOString() });
        return { outcome: "shelved", detach: true };
      } },
    },
    tools: {
      foreman_resubmit: tool("Return the unchanged proposal to the owner for reconsideration.", empty, ctx => {
        ctx.state.shelved = false;
        return {};
      }, ctx => ctx.state.shelved),
      foreman_revise: tool("Return the shelved proposal to discussion and selective revision.", empty,
        ctx => requestChanges(ctx.state), ctx => ctx.state.shelved),
    },
  });
}
