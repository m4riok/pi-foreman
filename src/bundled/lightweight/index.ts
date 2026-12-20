import { prompt, type Package } from "../../api.ts";
import { initialDraft, registerPlan, type Draft } from "./artifacts.ts";
import { markdown, presentation, questionnaireView } from "./artifact-views.ts";
import { implementationFeatures } from "./implementation.ts";
import { implementationStep } from "./deviations.ts";
import { deficiencies, registerExaminations } from "./examination.ts";
import { ref } from "./ids.ts";
import { planningPrompts } from "./prompts.ts";
import { registerReview, type Reviewed } from "./reviewer.ts";

const planning = ref("planning");
const implementation = ref("implementation");
const review = ref("review");
const type = ref("coding");

const lightweight: Package = {
  id: "lightweight", name: "Lightweight", version: 1,
  schema: {
    create: "DEFINE TABLE lightweight_work SCHEMAFULL; DEFINE FIELD work ON lightweight_work TYPE object FLEXIBLE;",
    migrations: {},
  },
  data: {
    initial: (): Reviewed => ({ ...initialDraft(), baselines: [], deviations: [] }),
    read: "SELECT VALUE work FROM ONLY type::record('lightweight_work', $task);",
    write: "UPSERT type::record('lightweight_work', $task) SET work = $data;",
    delete: "DELETE type::record('lightweight_work', $task);",
  },
  register(api) {
    api.type<Reviewed>(type, { name: "Lightweight", phases: [planning, implementation, review] });
    api.phase<Draft>(planning, {
      name: "Planning",
      guidance: prompt(`Investigate and prepare the questionnaire and implementation plan. Do not implement until the owner advances to Implementation. ${planningPrompts.delegation}`),
      repeatPrompt: prompt("Revisit the existing deliverables. Inspect them before revising only what has changed. Preserve unaffected IDs and records. Suspend implementation and tell workers to pause until the owner advances again."),
      artifacts({ state }) {
        const { book } = state;
        const populated = book.requirements.length || book.choices.length || book.decisions.length || book.files.length || book.assessments.length;
        return [
          { label: "Scratchpad", ...presentation(state.scratchpad, markdown), complete: () => !!state.scratchpad.trim(),
            description: "Shared working notes, research and ideas. These notes do not define the approved scope." },
          { label: "Questionnaire", ...presentation(populated ? book : undefined, questionnaireView),
            complete: () => !deficiencies(state).length,
            description: "Requirements, open questions, architectural decisions and proposed file operations with their justifications." },
        ];
      },
    });
    registerExaminations(api);
    registerPlan(api);
    api.phase(implementation, { name: "Implementation", status: implementationFeatures().status });
    api.step(implementation, implementationStep());
    registerReview(api);
    api.workflow({ id: type, type, name: "Lightweight", steps: [
      ["discussion", "requirements", "confirmation", "choices", "architecture", "files", "decisions", "declarations",
        "settle", "consult", "plan"].map(ref),
      [implementation], [review],
    ] });
  },
};
export default lightweight;
