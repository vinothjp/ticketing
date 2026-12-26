import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, Min, ValidateNested,
} from 'class-validator';

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class PlannerBreakDto {
  @IsString() @IsNotEmpty() name: string;
  @Matches(HHMM, { message: 'Break times are HH:mm' }) from: string;
  @Matches(HHMM, { message: 'Break times are HH:mm' }) to: string;
}

/** The Organization's Resource planner template (Admin). */
export class PlannerTemplateDto {
  @Matches(HHMM, { message: 'The working day starts at an HH:mm time' }) dayStart: string;
  @Matches(HHMM, { message: 'The working day ends at an HH:mm time' }) dayEnd: string;
  @IsInt() @Min(15) @Max(240) slotMinutes: number;
  @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => PlannerBreakDto) breaks: PlannerBreakDto[];
}

/**
 * A task's place on the planner: the day (on the tenant's time zone) and the
 * minute of the day its slot starts. `ticketId` is the ticket the planner was
 * opened from — its assigned agent may move anyone's block (client request).
 */
export class PlanTaskDto {
  @Matches(DAY, { message: 'Dates are YYYY-MM-DD' }) date: string;
  @IsInt() @Min(0) @Max(24 * 60) startMinute: number;
  @IsOptional() @IsString() ticketId?: string;
}

/** Where a new task goes on the planner — sent with Add task (`CreateTaskDto.plan`). */
export class NewTaskPlanDto {
  @Matches(DAY, { message: 'Dates are YYYY-MM-DD' }) date: string;
  @IsInt() @Min(0) @Max(24 * 60) startMinute: number;
}
