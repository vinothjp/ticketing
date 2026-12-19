import {
  IsDateString,
  IsNumber,
  IsObject,
  Max,
  Min,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdateTicketDto {
  @IsOptional() @IsString() ticketStatus?: string;
  @IsOptional() @IsString() priority?: string;
  @IsOptional() @IsString() ticketCategory?: string;
  @IsOptional() @IsString() subCategory?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  @IsOptional() @IsDateString() expectedResolutionDate?: string;

  @IsOptional() @IsObject() customFields?: Record<string, unknown>;

  /**
   * What the client is asked for when a client ticket moves to "Awaiting
   * End-user Response" — required then; emailed to them (Additional Information
   * Requested) and posted into the ticket's chat.
   */
  @IsOptional() @IsString() @MaxLength(4000) requestedInformation?: string;

  /**
   * What is pending with SAP — an SAP incident number and what it owes —
   * required on a move to "Currently Not Feasible - Awaiting from SAP".
   */
  @IsOptional() @IsString() @MaxLength(4000) sapNote?: string;

  /** Why staff are taking a Resolved ticket back to work — required then (a staff reopen). */
  @IsOptional() @IsString() @MaxLength(4000) reopenReason?: string;

  /** Why the ticket is being rejected — required on a move to Rejected. */
  @IsOptional() @IsString() @MaxLength(4000) rejectionReason?: string;

  /** Estimated hours — set once, never changed; charged to the client's support hours. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(9999) estimatedHours?: number;

  /** The original ticket — required on a move to Duplicate (same client). */
  @IsOptional() @IsString() duplicateOfId?: string;
}
