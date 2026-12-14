import { Type } from "typebox";
import type { Registration } from "../../api.ts";
import { amendment, configuration, planning, registerType } from "./coding.ts";
import { drafting, settled, type Draft } from "./artifacts.ts";
import { registerPlanningStep } from "./examination.ts";
import { writing } from "./prompts.ts";
import { text, tool } from "./tools.ts";

export const prdPrompt = `Write one free-form Markdown PRD from confirmed requirements and settled product decisions. Describe observable, testable behavior for a reader unfamiliar with the architecture. Preserve requirement IDs. Derive acceptance criteria without expanding scope. Technical constraints only if the owner required them. Do not invent assumptions, exclusions, restrictions, defaults, validation, security or performance targets, failure behavior or enhancements. Return missing choices to planning.
# Product Requirements Document: [Task title]
## Overview: purpose, relevant current behavior and expected outcome
## Scope: inclusions, explicit exclusions and existing behavior to preserve
## Functional requirements: ID, title, description, expected behavior and acceptance criteria per requirement; condition or trigger and observable response where appropriate
## User workflows: preconditions, flow and expected result
## Business rules and constraints: established rules governing product behavior
## Non-functional requirements: only those explicitly established
## Acceptance scenarios: reference requirement IDs and use Given/When/Then where helpful
${writing}`;

export function registerPrd(api: Registration, phase: string) {
  registerPlanningStep<Draft>(api, phase, "prd", {
    name: "Product requirements", ...drafting("prd", prdPrompt),
    tools: { foreman_prd: tool("Submit one Markdown PRD.", Type.Object({ markdown: text }), ({state}, input) => {
      state.prd = input.markdown;
      return {};
    }, settled) },
    advance(ctx) {
      if (!settled(ctx)) return { outcome: "revise" };
      return ctx.state.prd ? { outcome: "prepared" } : { message: "Missing PRD" };
    },
  });
}

export const full = configuration("full", "Full", ["prd", "plan"]);
export function registerFull(api: Registration) {
  registerType(api, full);
  registerPrd(api, planning);
  registerPrd(api, amendment);
}
