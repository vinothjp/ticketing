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
  /** The face verified ahead of the punch (POST face-verify) — its round id. */
  @IsOptional() @IsString() faceRoundId?: string;
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
  @IsIn(LOCATION_TYPES as unknown as string[]) locationType!: string;
  @IsOptional() @IsString() customerCompanyId?: string;
  /** Checking in outside every location of the customer: why. An Admin then decides. */
  @IsOptional() @IsString() @MaxLength(500) exceptionReason?: string;
  /** After the face check failed 5 times (client request): send this punch for Admin approval instead. */
  @IsOptional() @IsIn(['true', 'false']) faceApproval?: string;
}

export class CheckOutDto {
  /** The face verified ahead of the punch (POST face-verify) — its round id. */
  @IsOptional() @IsString() faceRoundId?: string;
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
  /** After the face check failed 5 times (client request): send this punch for Admin approval instead. */
  @IsOptional() @IsIn(['true', 'false']) faceApproval?: string;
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

/** Verify the face ahead of a punch (client request). */
export class FaceVerifyDto {
  @IsIn(['CHECK_IN', 'CHECK_OUT', 'TRIP_START']) kind!: string;
}

/** An Admin's decision on a face check sent for approval. */
export class FaceDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() note?: string;
}

/** An Admin's decision on a missed check-out. */
export class MissedDecisionDto {
  @IsBoolean() approve!: boolean;
  @IsOptional() @IsString() note?: string;
}
