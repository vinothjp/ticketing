import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { TR_STATUSES, TR_TYPES } from '../transport-status';

export class AddTransportDto {
  /** TICKET = raised on the ticket itself (client request); taskId is then the ticket's id. */
  @IsIn(['TICKET_TASK', 'CR_TASK', 'TICKET']) taskKind!: 'TICKET_TASK' | 'CR_TASK' | 'TICKET';
  @IsString() @IsNotEmpty() taskId!: string;
  @IsString() @IsNotEmpty() @MaxLength(20) trNumber!: string;
  @IsIn(TR_TYPES as unknown as string[]) trType!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class MoveTransportDto {
  @IsIn(TR_STATUSES as unknown as string[]) status!: string;
  /** Required for Rejected (QA failed) and Cancelled. */
  @IsOptional() @IsString() @MaxLength(1000) remarks?: string;
}

/** The ticket's TR required box (Details tab). */
export class SetTicketTrRequiredDto {
  @IsBoolean() required!: boolean;
}

/** Hand a TR to another Basis consultant (Admin or the starred Basis lead). */
export class SetTransportBasisDto {
  @IsString() @IsNotEmpty() userId!: string;
}

/** The Customer admin's Approve / Reject on TRs awaiting them. */
export class DecideTransportsDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(200) @IsString({ each: true }) ids!: string[];
  @IsIn(['APPROVE', 'REJECT']) decision!: 'APPROVE' | 'REJECT';
  /** Required to reject. */
  @IsOptional() @IsString() @MaxLength(1000) reason?: string;
}

/** The customer's TR Review export: the TRs on their screen (none = all of theirs). */
export class ExportTransportsDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('4', { each: true }) ids?: string[];
}

/** The provider's export: TR ids, and `pending:<task or ticket id>` for a "TR pending" row. */
export class ExportStaffTransportsDto {
  @IsOptional() @IsArray() @ArrayMaxSize(5000)
  @Matches(/^(pending:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { each: true })
  ids?: string[];
}
