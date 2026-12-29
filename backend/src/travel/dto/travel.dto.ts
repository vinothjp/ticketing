import { IsIn, IsNumberString, IsOptional, IsString, MaxLength } from 'class-validator';

/** Where a trip is going (client decision: a client, or back to the office or home). */
export const DESTINATION_TYPES = ['CLIENT', 'OFFICE', 'HOME'] as const;

/** Start and end arrive as multipart (the odometer photo rides with them), so every field is a string. */
export class StartTripDto {
  @IsString() @MaxLength(60) vehicle!: string;
  @IsIn(DESTINATION_TYPES as unknown as string[]) destinationType!: string;
  @IsOptional() @IsString() customerCompanyId?: string;
  @IsNumberString() odometer!: string;
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
  /** A Marketing employee's first trip: the face verified ahead of it (POST api/attendance/face-verify). */
  @IsOptional() @IsString() faceRoundId?: string;
  /** A Marketing employee's first trip, after the face check failed 5 times: send it for Admin approval. */
  @IsOptional() @IsIn(['true', 'false']) faceApproval?: string;
}

export class EndTripDto {
  @IsNumberString() odometer!: string;
  @IsNumberString() latitude!: string;
  @IsNumberString() longitude!: string;
  @IsOptional() @IsNumberString() accuracy?: string;
  /** "true" / "false" — No by default (client request). */
  @IsOptional() @IsIn(['true', 'false']) toll?: string;
  @IsOptional() @IsNumberString() tollAmount?: string;
}
