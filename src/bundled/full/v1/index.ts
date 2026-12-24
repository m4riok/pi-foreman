import { TaskType, type Package, type Registration } from "../../../api.ts";
import { Coding } from "./identity.ts";
import { Planning, ImplementationPhase, ForemanReview } from "./phases/coding.ts";
import { Discussion } from "./steps/discussion.ts";
import { Requirements } from "./steps/requirements.ts";
import { OpenDecisions } from "./steps/open-decisions.ts";
import { ScopeReview } from "./steps/scope-review.ts";
import { Architecture } from "./steps/architecture.ts";
import { Files } from "./steps/files.ts";
import { ArchitecturalJustification } from "./steps/architectural-justification.ts";
import { FileJustification } from "./steps/file-justification.ts";
import { ProposalReview } from "./steps/proposal-review.ts";
import { ProductRequirements } from "./steps/product-requirements.ts";
import { DraftPlan } from "./steps/implementation-plan.ts";
import { DeliverablesReview } from "./steps/deliverables-review.ts";
import { Implementation, type Work } from "./steps/implementation.ts";
import { FreeReview } from "./steps/free-review.ts";
import { SequentialReview } from "./steps/sequential-review.ts";
import { TargetedReview } from "./steps/targeted-review.ts";
import { ReviewAssessment } from "./steps/review-assessment.ts";

class CodingTask extends TaskType<Work> {
  readonly name = Coding.name;
  readonly phases = [Coding.planning, Coding.implementation, Coding.review];
}

class Full implements Package {
  readonly id = Coding.id;
  readonly name = Coding.name;
  readonly version = Coding.version;
  private readonly table = this.id + "_work";

  readonly schema = {
    create: `DEFINE TABLE ${this.table} SCHEMAFULL;
      DEFINE FIELD work ON ${this.table} TYPE object FLEXIBLE;
      DEFINE TABLE documents SCHEMALESS;`,
    migrations: {},
  };
  readonly data = {
    initial(): Work { return { baselines: [] }; },
    read: `SELECT VALUE work FROM ONLY type::record('${this.table}', $task);`,
    write: `UPSERT type::record('${this.table}', $task) SET work = $data;`,
    delete: `DELETE type::record('${this.table}', $task);`,
  };

  register(api: Registration) {
    const { type, ref, planning, implementation, review } = Coding;
    api.type(type, CodingTask);
    api.phase(planning, Planning);
    api.phase(implementation, ImplementationPhase);
    api.phase(review, ForemanReview);

    api.step(ref("discussion"), Discussion);
    api.step(ref("requirements"), Requirements);
    api.step(ref("open-decisions"), OpenDecisions);
    api.step(ref("scope-review"), ScopeReview);
    api.step(ref("architecture"), Architecture);
    api.step(ref("files"), Files);
    api.step(ref("decisions"), ArchitecturalJustification);
    api.step(ref("declarations"), FileJustification);
    api.step(ref("proposal-review"), ProposalReview);
    api.step(ref("prd"), ProductRequirements);
    api.step(ref("plan"), DraftPlan);
    api.step(ref("deliverables-review"), DeliverablesReview);
    api.step(implementation, Implementation);
    api.step(ref("free-review"), FreeReview);
    api.step(ref("sequential-review"), SequentialReview);
    api.step(ref("targeted-review"), TargetedReview);
    api.step(ref("review-assessment"), ReviewAssessment);

    api.workflow({
      name: this.name, type, id: type,
      steps: [
        ["discussion", "requirements", "open-decisions", "scope-review", "architecture", "files",
          "decisions", "declarations", "proposal-review", "prd", "plan", "deliverables-review"].map(ref),
        [implementation],
        ["sequential-review", "targeted-review", "review-assessment"].map(ref),
      ],
    });
  }
}

export default new Full();
