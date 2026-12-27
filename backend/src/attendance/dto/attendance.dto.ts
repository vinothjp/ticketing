import { IsBoolean, IsDateString, IsIn, IsNotEmpty, IsNumberString, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Where the employee is working from (client request — default Office).
 * Marketing is recorded only, never checked; a customer visit is checked
 * against the client's locations.
 */
export const LOCATION_TYPES = ['OFFICE', 'CUSTOMER_VISIT', 'MARKETING'] as const;

/**
 * Check-in and check-out arrive as multipart (the live photo rides with them),
 * so every field is a string here and is parsed in the service.
 */
export class CheckInDto {
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
  @IsIn(LOCATION_TYPES as unknown as string[]) locationType!: string;
  @IsOptional() @IsString() customerCompanyId?: string;
  /** Checking in outside every location of the customer: why. An Admin then decides. */
  @IsOptional() @IsString() @MaxLength(500) exceptionReason?: string;
}

export class CheckOutDto {
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
}

/** The employee's account of a day they did not check out of. */
export class MissedCheckOutDto {
  @IsString() @IsNotEmpty() reason!: string;
  /** When they actually left (ISO). */
  @IsDateString() leftAt!: string;
}

/** An Admin's decision on a check-in made outside the customer's locations. */
export class ExceptionDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() note?: string;
}

/** An Admin's decision on a missed check-out. */
export class MissedDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() note?: string;
}
