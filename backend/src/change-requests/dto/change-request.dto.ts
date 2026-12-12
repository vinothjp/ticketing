import {
  IsString, IsOptional, IsNotEmpty, IsDateString, IsBoolean, IsIn, IsInt, IsNumber, IsObject, Min,
} from 'class-validator';
import { BILLING, CR_TASK_STATUSES } from '../change-stage';

// All categorical fields are free strings here — their allowed values are
// constrained by the CR option store on the client, so admins can extend the
// lists without a code change. Only `title` is mandatory.

/**
 * What a customer fills in on their own New Change Request form. Company,
 * source and the rest come from who they are, never from the body.
 */
export class CreateCustomerChangeRequestDto {
  // The product the change is on (one of theirs with CRs applicable). A CR
  // records no module (client request).
  @IsString() @IsNotEmpty() productId!: string;
  @IsString() @IsNotEmpty() title!: string;
  @IsString() @IsNotEmpty() description!: string;
  @IsOptional() @IsString() priority?: string;
  @IsOptional() @IsString() changeType?: string;
  @IsOptional() @IsString() changeGroup?: string;
  @IsOptional() @IsString() crType?: string;
  @IsOptional() @IsString() objective?: string;
  @IsOptional() @IsString() reasonForCr?: string;
  @IsOptional() @IsString() benefitToCustomer?: string;
  // When they need it (client request) — informational only, never enforced.
  @IsOptional() @IsDateString() requiredByDate?: string;
}

export class CreateChangeRequestDto {
  @IsString() @IsNotEmpty() title!: string;

  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() featureName?: string;

  // Customer company this CR belongs to — its admin approves the CR.
  @IsOptional() @IsString() customerCompanyId?: string;
  // The client product it is on (required for a customer CR). No module (client request).
  @IsOptional() @IsString() productId?: string;

  // Whether the change is raised for a customer or is one of our own. INTERNAL
  // clears the customer link entirely (see ChangeRequestsService).
  @IsOptional() @IsIn(['CUSTOMER', 'INTERNAL']) changeSource?: string;

  // Dropdown values (from the CR option store)
  @IsOptional() @IsString() customer?: string;
  @IsOptional() @IsString() projectName?: string;
  @IsOptional() @IsString() moduleName?: string;
  @IsOptional() @IsString() crType?: string;
  @IsOptional() @IsString() priority?: string;
  @IsOptional() @IsString() crCategory?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() requestedBy?: string;
  @IsOptional() @IsString() businessOwner?: string;
  @IsOptional() @IsString() functionalConsultant?: string;
  @IsOptional() @IsString() technicalConsultant?: string;
  @IsOptional() @IsString() projectManager?: string;

  // Change Management (ITIL) — General section
  @IsOptional() @IsString() changeType?: string;
  @IsOptional() @IsString() changeGroup?: string;
  @IsOptional() @IsString() changeOwner?: string;
  @IsOptional() @IsString() subCategory?: string;
  @IsOptional() @IsString() impact?: string;
  @IsOptional() @IsString() servicesAffected?: string;
  @IsOptional() @IsString() comments?: string;
  // Roles
  @IsOptional() @IsString() changeCoordinator?: string;
  @IsOptional() @IsString() implementor?: string;
  @IsOptional() @IsString() lineManager?: string;
  @IsOptional() @IsString() reviewer?: string;

  // Dates
  @IsOptional() @IsDateString() crDate?: string;
  @IsOptional() @IsDateString() crStartDate?: string;
  @IsOptional() @IsDateString() crEndDate?: string;
  @IsOptional() @IsDateString() targetReleaseDate?: string;
  @IsOptional() @IsDateString() expectedGoLiveDate?: string;

  // Business Requirement (Phase 2)
  @IsOptional() @IsString() requirementDetails?: string;
  @IsOptional() @IsString() objective?: string;
  @IsOptional() @IsString() reasonForCr?: string;
  @IsOptional() @IsString() benefitToCustomer?: string;

  // Blue Print (Phase 3)
  @IsOptional() @IsString() blueprintName?: string;
  @IsOptional() @IsString() blueprintVersionNumber?: string;
  @IsOptional() @IsString() blueprintPreparedBy?: string;
  @IsOptional() @IsString() blueprintReviewedBy?: string;
  @IsOptional() @IsString() blueprintApprovedBy?: string;
  @IsOptional() @IsDateString() blueprintApprovalDate?: string;
  @IsOptional() @IsString() blueprintRemarks?: string;

  // Impact Analysis (Phase 5)
  @IsOptional() @IsString() affectedModule?: string;
  @IsOptional() @IsString() affectedTables?: string;
  @IsOptional() @IsString() impactReports?: string;
  @IsOptional() @IsString() impactInterfaces?: string;
  @IsOptional() @IsString() impactForms?: string;
  @IsOptional() @IsString() impactWorkflow?: string;
  @IsOptional() @IsString() masterData?: string;
  @IsOptional() @IsString() authorizations?: string;
  @IsOptional() @IsString() performance?: string;
  @IsOptional() @IsString() risk?: string;
  @IsOptional() @IsNumber() estimatedHours?: number;
  @IsOptional() @IsString() complexity?: string;

  // Development Details (Phase 6)
  @IsOptional() @IsString() developer?: string;
  @IsOptional() @IsString() developmentStatus?: string;
  @IsOptional() @IsDateString() developmentStartDate?: string;
  @IsOptional() @IsDateString() completionDate?: string;
  @IsOptional() @IsString() transportNumber?: string;
  @IsOptional() @IsString() gitRepository?: string;
  @IsOptional() @IsString() buildNumber?: string;

  // Testing (Phase 7)
  @IsOptional() @IsString() testCase?: string;
  @IsOptional() @IsString() testingPerson?: string;
  @IsOptional() @IsString() testingStatus?: string;
  @IsOptional() @IsString() uatPerformedBy?: string;
  @IsOptional() @IsInt() defectCount?: number;
  @IsOptional() @IsString() retest?: string;
  @IsOptional() @IsString() testApproval?: string;

  // Deployment (Phase 8)
  @IsOptional() @IsString() deploymentPlan?: string;
  @IsOptional() @IsString() goLiveChecklist?: string;
  @IsOptional() @IsString() rollbackPlan?: string;
  @IsOptional() @IsString() transportList?: string;
  @IsOptional() @IsDateString() deploymentDate?: string;
  @IsOptional() @IsString() supportWindow?: string;
}

export class CrRejectDto {
  @IsString() @IsNotEmpty() reason!: string;
}

// Move a CR to the next stage. Server enforces "next only" (no skipping).
export class AdvanceStageDto {
  @IsString() @IsNotEmpty() targetStage!: string;
}

// CAB (Change Approval Board) sign-off decision on a CR.
export class UpdateChangeRequestDto {
  @IsOptional() @IsString() customerCompanyId?: string;
  // Sent to the customer with the FSD (Planning); saved on its own too.
  @IsOptional() @IsString() fsdComments?: string;
  @IsOptional() @IsString() @IsNotEmpty() title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() featureName?: string;

  @IsOptional() @IsString() customer?: string;
  @IsOptional() @IsString() projectName?: string;
  @IsOptional() @IsString() moduleName?: string;
  @IsOptional() @IsString() crType?: string;
  @IsOptional() @IsString() priority?: string;
  @IsOptional() @IsString() crCategory?: string;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() requestedBy?: string;
  @IsOptional() @IsString() businessOwner?: string;
  @IsOptional() @IsString() functionalConsultant?: string;
  @IsOptional() @IsString() technicalConsultant?: string;
  @IsOptional() @IsString() projectManager?: string;

  // Change Management (ITIL) — General section
  @IsOptional() @IsString() changeType?: string;
  @IsOptional() @IsString() changeGroup?: string;
  @IsOptional() @IsString() changeOwner?: string;
  @IsOptional() @IsString() subCategory?: string;
  @IsOptional() @IsString() impact?: string;
  @IsOptional() @IsString() servicesAffected?: string;
  @IsOptional() @IsString() comments?: string;
  // Roles
  @IsOptional() @IsString() changeCoordinator?: string;
  @IsOptional() @IsString() implementor?: string;
  @IsOptional() @IsString() lineManager?: string;
  @IsOptional() @IsString() reviewer?: string;
  @IsOptional() @IsObject() stageNotes?: Record<string, string>;
  @IsOptional() @IsIn(['CUSTOMER', 'INTERNAL']) changeSource?: string;

  @IsOptional() @IsDateString() crDate?: string;
  @IsOptional() @IsDateString() crStartDate?: string;
  @IsOptional() @IsDateString() crEndDate?: string;
  @IsOptional() @IsDateString() targetReleaseDate?: string;
  @IsOptional() @IsDateString() expectedGoLiveDate?: string;

  // Business Requirement (Phase 2)
  @IsOptional() @IsString() requirementDetails?: string;
  @IsOptional() @IsString() objective?: string;
  @IsOptional() @IsString() reasonForCr?: string;
  @IsOptional() @IsString() benefitToCustomer?: string;

  // Blue Print (Phase 3)
  @IsOptional() @IsString() blueprintName?: string;
  @IsOptional() @IsString() blueprintVersionNumber?: string;
  @IsOptional() @IsString() blueprintPreparedBy?: string;
  @IsOptional() @IsString() blueprintReviewedBy?: string;
  @IsOptional() @IsString() blueprintApprovedBy?: string;
  @IsOptional() @IsDateString() blueprintApprovalDate?: string;
  @IsOptional() @IsString() blueprintRemarks?: string;

  // Impact Analysis (Phase 5)
  @IsOptional() @IsString() affectedModule?: string;
  @IsOptional() @IsString() affectedTables?: string;
  @IsOptional() @IsString() impactReports?: string;
  @IsOptional() @IsString() impactInterfaces?: string;
  @IsOptional() @IsString() impactForms?: string;
  @IsOptional() @IsString() impactWorkflow?: string;
  @IsOptional() @IsString() masterData?: string;
  @IsOptional() @IsString() authorizations?: string;
  @IsOptional() @IsString() performance?: string;
  @IsOptional() @IsString() risk?: string;
  @IsOptional() @IsNumber() estimatedHours?: number;
  @IsOptional() @IsString() complexity?: string;

  // Development Details (Phase 6)
  @IsOptional() @IsString() developer?: string;
  @IsOptional() @IsString() developmentStatus?: string;
  @IsOptional() @IsDateString() developmentStartDate?: string;
  @IsOptional() @IsDateString() completionDate?: string;
  @IsOptional() @IsString() transportNumber?: string;
  @IsOptional() @IsString() gitRepository?: string;
  @IsOptional() @IsString() buildNumber?: string;

  // Testing (Phase 7)
  @IsOptional() @IsString() testCase?: string;
  @IsOptional() @IsString() testingPerson?: string;
  @IsOptional() @IsString() testingStatus?: string;
  @IsOptional() @IsString() uatPerformedBy?: string;
  @IsOptional() @IsInt() defectCount?: number;
  @IsOptional() @IsString() retest?: string;
  @IsOptional() @IsString() testApproval?: string;

  // Deployment (Phase 8)
  @IsOptional() @IsString() deploymentPlan?: string;
  @IsOptional() @IsString() goLiveChecklist?: string;
  @IsOptional() @IsString() rollbackPlan?: string;
  @IsOptional() @IsString() transportList?: string;
  @IsOptional() @IsDateString() deploymentDate?: string;
  @IsOptional() @IsString() supportWindow?: string;
}

// --- CR attachments ---

export class CrAttachmentLinkDto {
  @IsString() @IsNotEmpty() entityType!: string;
  @IsString() @IsNotEmpty() url!: string;
  @IsOptional() @IsString() fileName?: string;
  @IsOptional() @IsString() title?: string;
}

// --- CR option store ---

export class CreateCrOptionDto {
  @IsString() @IsNotEmpty() listKey!: string;
  @IsString() @IsNotEmpty() value!: string;
  @IsString() @IsNotEmpty() label!: string;
  @IsOptional() @IsString() parentValue?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

export class UpdateCrOptionDto {
  @IsOptional() @IsString() @IsNotEmpty() value?: string;
  @IsOptional() @IsString() @IsNotEmpty() label?: string;
  @IsOptional() @IsString() parentValue?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

// ---- Commercial flow ------------------------------------------------------

/** The Admin's review at Submission: Commercial or Free, and the FSD approval agent. */
export class ReviewCrDto {
  @IsIn(BILLING as unknown as string[]) billing!: string;
  // Picked on a Free change, or once the customer has accepted the charge.
  @IsOptional() @IsString() @IsNotEmpty() fsdAgentUserId?: string;
  // Sent to the customer with the charge to accept (Commercial only).
  @IsOptional() @IsString() comment?: string;
}

/** The functional agent, picked by an Admin after the amount (a Free change: the FSD) is approved. */
export class AssignFunctionalAgentDto {
  @IsString() @IsNotEmpty() userId!: string;
}

export class SendFsdDto {
  @IsOptional() @IsString() comments?: string;
}

export class SendQuoteDto {
  @IsNumber() @Min(0.01) amount!: number;
  // The agreed delivery date, offered with the amount (client request).
  @IsDateString() deliveryDate!: string;
  @IsOptional() @IsString() comment?: string;
}

export class CrApprovalDecisionDto {
  @IsIn(['APPROVED', 'REJECTED']) decision!: string;
  @IsOptional() @IsString() reason?: string;
}

export class CreateCrTaskDto {
  @IsString() @IsNotEmpty() title!: string;
  // A sub-task: the task it sits under (same CR).
  @IsOptional() @IsString() parentTaskId?: string | null;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() assigneeUserId?: string | null;
  @IsOptional() @IsDateString() dueDate?: string | null;
  /** SAP S/4HANA only: the task needs Transport Requests (the TR Review screen). */
  @IsOptional() @IsBoolean() trRequired?: boolean;
}

export class CustomerReviewDto {
  @IsString() @IsNotEmpty() notes!: string;
}

// ---- UAT (client request) ----
// The customer's part of a scenario (client request): Pass / Fail and their
// remarks, once UAT is kicked off. The scenario itself is the provider's.
export class CustomerUatScenarioDto {
  @IsOptional() @IsIn(['PASS', 'FAIL', '']) status?: string | null;
  @IsOptional() @IsString() clientRemarks?: string | null;
}

// The Admin / functional agent write the scenarios at Implementation (client request).
export class ProviderUatScenarioDto {
  @IsOptional() @IsString() scenario?: string;
  @IsOptional() @IsString() startAt?: string | null;   // ISO date-time
  @IsOptional() @IsString() endAt?: string | null;
  @IsOptional() @IsString() clientRepresentative?: string | null;
  @IsOptional() @IsString() ownership?: string | null;
  @IsOptional() @IsString() consultantRemarks?: string | null;
}

export class CustomerUatDefectDto {
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() scenarioId?: string | null;
  @IsOptional() @IsString() comments?: string | null;
}

export class ProviderUatDefectDto {
  @IsOptional() @IsString() assigneeUserId?: string | null;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsString() comments?: string | null;
  /** The time the fix took — required when the status moves to Fixed (client request). */
  @IsOptional() @IsNumber() @Min(0.01) logHours?: number;
  @IsOptional() @IsString() logNote?: string;
  /** Why a Fixed defect goes back to work — required for that move (client request). */
  @IsOptional() @IsString() reopenNote?: string;
}

export class UatTimeDto {
  @IsNumber() @Min(0.01) hours!: number;
  @IsOptional() @IsString() note?: string;
}

export class MoveCrTaskDto {
  @IsIn(['up', 'down']) direction!: 'up' | 'down';
}

export class UpdateCrTaskDto {
  @IsOptional() @IsString() @IsNotEmpty() title?: string;
  @IsOptional() @IsString() description?: string | null;
  @IsOptional() @IsIn(CR_TASK_STATUSES as unknown as string[]) status?: string;
  @IsOptional() @IsString() assigneeUserId?: string | null;
  @IsOptional() @IsDateString() dueDate?: string | null;
  /** The time the task took — required when it moves to Completed (client request). */
  @IsOptional() @IsNumber() @Min(0.01) logHours?: number;
  @IsOptional() @IsString() logNote?: string;
  /** Why a Completed task goes back to work — required for that move (client request). */
  @IsOptional() @IsString() reopenNote?: string;
  /** SAP S/4HANA only: the task needs Transport Requests (the TR Review screen). */
  @IsOptional() @IsBoolean() trRequired?: boolean;
}
