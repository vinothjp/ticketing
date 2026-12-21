import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { DAY_PARTS, DAY_RE, LEAVE_KINDS, TIME_RE } from '../leave-meta';

export class CreateLeaveDto {
  // Admin only: the employee the record is for (past records, or on someone's behalf).
  @IsOptional() @IsString() userId?: string;

  @IsIn([...LEAVE_KINDS]) kind!: string;

  // Checked against the tenant's `leaveType` option list in the service.
  @IsOptional() @IsString() @MaxLength(100) leaveType?: string;

  @Matches(DAY_RE, { message: 'From date must be a date' }) fromDate!: string;
  @IsOptional() @Matches(DAY_RE, { message: 'To date must be a date' }) toDate?: string;
  @IsOptional() @IsIn([...DAY_PARTS]) dayPart?: string;

  @IsOptional() @Matches(TIME_RE, { message: 'Start time must be HH:mm' }) startTime?: string;
  @IsOptional() @Matches(TIME_RE, { message: 'End time must be HH:mm' }) endTime?: string;

  @IsString() @MinLength(3, { message: 'Give a reason' }) @MaxLength(1000) reason!: string;

  // Admin only: record an earlier, already-approved leave/permission straight away.
  @IsOptional() @IsBoolean() recordApproved?: boolean;
}

export class LeaveDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class LeaveCancelDto {
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
