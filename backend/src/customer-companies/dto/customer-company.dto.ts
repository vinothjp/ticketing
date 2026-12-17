import { IsOptional, IsString, IsInt, IsNumber, Min, Max, IsEmail, IsArray, IsDateString, IsBoolean, MinLength, IsIn } from 'class-validator';
import { CLIENT_TYPES, type ClientType } from '../client-type';
import { TICKET_CLOSERS } from '../../tickets/ticket-closers';

// Agreed support-hours pool. Shared by create + update so both validate the same way.
class SupportHoursFields {
  @IsOptional() @IsNumber() @Min(0) agreedSupportHours?: number;
  @IsOptional() @IsDateString() supportPeriodStart?: string;
  @IsOptional() @IsDateString() supportPeriodEnd?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) supportAlertThresholdPct?: number;
}

export class CreateCompanyDto extends SupportHoursFields {
  @IsString() name!: string;
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsString() companyCode?: string | null;
  @IsOptional() @IsEmail() contactEmail?: string;
  @IsOptional() @IsString() contactPerson?: string;
  @IsOptional() @IsString() contactNumber?: string;
  @IsOptional() @IsString() region?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(50) maxContacts?: number;
  @IsOptional() @IsString() status?: string;
  // What the client bought — the New Client form requires it; the import leaves it
  // to the column default (AMC). Changed afterwards only through PUT :id/client-type.
  @IsOptional() @IsIn(CLIENT_TYPES) clientType?: ClientType;
  // Products this company uses (limits what they can raise tickets for).
  @IsOptional() @IsArray() @IsString({ each: true }) productIds?: string[];
  // The client's one CustomerAdmin: either a new login (the three fields) or an
  // existing, unlinked CustomerAdmin (`adminUserId`). Required from the New
  // Client form; the import creates clients without one. After this hand-off,
  // all further user management is done by the customer themselves.
  @IsOptional() @IsString() adminUsername?: string;
  @IsOptional() @IsEmail() adminEmail?: string;
  @IsOptional() @IsString() @MinLength(6) adminPassword?: string;
  @IsOptional() @IsString() adminUserId?: string;
}

/** Gives an existing, admin-less client its admin — the same two modes as on create. */
/** Send welcome emails: the clients to send to — none = every listed client not yet sent one. */
export class SendWelcomeDto {
  @IsOptional() @IsArray() @IsString({ each: true }) companyIds?: string[];
}

export class CustomerAdminDto {
  @IsOptional() @IsString() userId?: string;
  @IsOptional() @IsString() username?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MinLength(6) password?: string;
}

export class UpdateCompanyDto extends SupportHoursFields {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() code?: string;
  @IsOptional() @IsString() companyCode?: string | null;
  @IsOptional() @IsEmail() contactEmail?: string;
  @IsOptional() @IsString() contactPerson?: string;
  @IsOptional() @IsString() contactNumber?: string;
  @IsOptional() @IsString() region?: string | null;
  @IsOptional() @IsInt() @Min(1) @Max(50) maxContacts?: number;
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) productIds?: string[];
  // Whether tickets this client raises are auto-routed to a free consultant.
  // Scope-independent, so it is written here rather than through SetContractDto,
  // whose settings block only runs for a CUSTOMER-scope contract.
  @IsOptional() @IsBoolean() autoAssignTickets?: boolean;
  // Who may resolve / reject / close this client's tickets; [] = not configured.
  @IsOptional() @IsArray() @IsIn(TICKET_CLOSERS, { each: true }) ticketClosers?: string[];
  // The client's one account manager (internal staff); null clears it.
  @IsOptional() @IsString() accountManagerId?: string | null;
}

export class CreateContactDto {
  @IsString() username!: string;
  @IsEmail() email!: string;
  @IsString() password!: string;
}
