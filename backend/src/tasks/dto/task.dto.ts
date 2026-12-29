import {
  ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsNotEmpty, Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ValidateNested } from 'class-validator';
import { TASK_STATUSES } from '../task-status';
import { NewTaskPlanDto } from '../../resource-planner/dto/planner.dto';

export class CreateTaskDto {
  // One field describes a task (client request): the description, required. The
  // stored title is derived from it (`taskTitleFrom`); a title sent alone (an
  // older client such as the mobile app) stands in for the description.
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() assigneeUserId?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  // What the task is expected to take. Asked for when the task is raised because
  // it is the figure the "log time" prompt is prefilled with on the first status
  // change — an estimate, never itself charged to the support-hours pool.
  @IsOptional() @IsNumber() @Min(0) estimatedHours?: number;
  // The "Technical assistance" tick (client request): the task goes to the
  // product line's technical lead unless an assignee is given, and is refused
  // when no lead applies. Create-only — it stays with the task.
  @IsOptional() @IsBoolean() technicalAssistance?: boolean;
  // The technical assistance category (TicketTechAssistance.id) this task is
  // raised under; none = a functional task.
  @IsOptional() @IsString() techAssistanceId?: string;
  // The Resource planner's "Assign to technical team" (client request): the
  // category (its option value) the task is raised under — ticked on the ticket
  // first when it isn't yet, exactly as the Details tab's box does.
  @IsOptional() @IsString() techCategory?: string;
  // The "Not completed" task this one takes over from.
  @IsOptional() @IsString() followsTaskId?: string;
  // SAP S/4HANA only: the task needs Transport Requests (the TR Review screen).
  @IsOptional() @IsBoolean() trRequired?: boolean;
  // Its block on the Resource planner (client request): Add task opens the
  // planner and the task is created only once it is dropped on the assignee's
  // free slots. Needs a whole-hour estimate; checked by `placeTask`.
  @IsOptional() @ValidateNested() @Type(() => NewTaskPlanDto) plan?: NewTaskPlanDto;
}

export class UpdateTaskDto {
  @IsOptional() @IsString() title?: string;
  @IsOptional() @IsString() description?: string;
  // A technical task's resolution notes — the technical side's, required on its
  // move to Resolved / Completed (`TasksService.update`).
  @IsOptional() @IsString() resolutionNotes?: string;
  @IsOptional() @IsString() assigneeUserId?: string;
  @IsOptional() @IsIn(TASK_STATUSES as unknown as string[]) status?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  @IsOptional() @IsInt() sortOrder?: number;
  // SAP S/4HANA only: the task needs Transport Requests (the TR Review screen).
  @IsOptional() @IsBoolean() trRequired?: boolean;
  // `estimatedHours` is deliberately absent: the estimate is what the task was
  // raised against, so it is typed once on create and read-only thereafter — a
  // figure that could be edited afterwards is not an estimate. The global
  // `forbidNonWhitelisted` pipe rejects it outright rather than ignoring it.
  //
  // Time actually spent, booked as a `TicketWorklog` against this task. Sent by
  // the edit screen's completion prompt; a zero or absent figure books nothing,
  // so an edit that only renames the task charges no hours.
  @IsOptional() @IsNumber() @Min(0) logHours?: number;
  // Why a completed task is being pulled back open. Mandatory on that one
  // transition (`TasksService.update` rejects a blank one) and ignored on every
  // other, so it is optional here.
  @IsOptional() @IsString() reopenNote?: string;
  // Why the work was not finished — required to mark a task Not resolved or Not
  // completed (a listed reason), and to cancel a technical task (free text).
  @IsOptional() @IsString() outcomeNote?: string;
}

/** The Tasks tab's bulk Acknowledge: the ticked tasks, all of them finished. */
export class AcknowledgeTasksDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(200) @IsString({ each: true }) taskIds: string[];
}
