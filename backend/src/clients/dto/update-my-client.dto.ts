import { IsString, IsOptional, IsEmail, IsInt, IsNumber, Min, Max, IsBoolean, IsIn, IsTimeZone, ValidateIf } from 'class-validator';
import { ISSUE_TYPES } from '../../tickets/auto-assign';

export class UpdateMyClientDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  contactPhone?: string;

  // Days after resolution during which a ticket may still be reopened. Defaults
  // to 30; past the window the ticket screen tells the user to raise a new one.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  ticketReopenWindowDays?: number;

  // Days a resolved ticket waits for the client's acknowledgement before it
  // closes itself. Defaults to 3.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(365)
  ticketAutoCloseDays?: number;

  // How many times one ticket may be reopened. Defaults to 3; 0 means a
  // resolved ticket is never reopened and the user raises a new one.
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  ticketMaxReopens?: number;

  // Token pattern every date on the ticket screens is rendered with. Picked from
  // the DATE_FORMAT option list, so it is validated as free text here rather
  // than against a fixed enum — an admin may add a pattern of their own.
  @IsOptional()
  @IsString()
  dateFormat?: string;

  // Clock appended to `dateFormat` wherever a date-and-time stamp is shown.
  // Picked from the TIME_FORMAT option list.
  @IsOptional()
  @IsString()
  timeFormat?: string;

  // IANA time zone (`Asia/Kolkata`) ticket emails print their times in.
  @IsOptional()
  @IsTimeZone({ message: 'Pick a valid time zone' })
  timeZone?: string;

  // The currency the organization trades in, from the CURRENCY option list.
  // Stored config — no screen reads it yet.
  @IsOptional()
  @IsString()
  currency?: string;

  // Critical ticket admin: the address every Critical ticket is emailed to, and
  // the switch for it. An empty string clears the address; switching on without
  // one is refused by the service.
  @IsOptional()
  @ValidateIf((_o, v) => v !== '' && v !== null)
  @IsEmail({}, { message: 'Enter a valid critical ticket admin email' })
  criticalTicketEmail?: string | null;

  @IsOptional()
  @IsBoolean()
  criticalTicketAlerts?: boolean;

  // Leave & Permission: permission hours one employee may take a month
  // (null = no limit) and how far up the manager line an approval may be given.
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(744)
  permissionHoursPerMonth?: number | null;

  @IsOptional()
  @IsIn(['IMMEDIATE', 'ALL_LEVELS'], { message: 'Approval scope must be Immediate manager or All levels' })
  leaveApprovalScope?: string;

  // Paid leave (client request): leave days (any type) and permissions paid in
  // one payroll month — the rest is LOP — and the day the payroll month starts
  // (it ends the day before, next month). null = no paid limit / the calendar month.
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 1 }, { message: 'Paid leaves per month must be a number of days (halves allowed)' })
  @Min(0)
  @Max(31)
  paidLeavesPerMonth?: number | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt({ message: 'Paid permissions per month must be a whole number' })
  @Min(0)
  @Max(100)
  paidPermissionsPerMonth?: number | null;

  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt({ message: 'Payroll month start must be a day from 1 to 28' })
  @Min(1, { message: 'Payroll month start must be a day from 1 to 28' })
  @Max(28, { message: 'Payroll month start must be a day from 1 to 28' })
  payrollStartDay?: number | null;

  // Ticket auto-assignment: open tickets an agent may hold before auto-routing
  // treats them as busy. null = no limit.
  @IsOptional()
  @ValidateIf((_o, v) => v !== null)
  @IsInt({ message: 'Max open tickets per agent must be a whole number' })
  @Min(1, { message: 'Max open tickets per agent must be at least 1' })
  @Max(1000)
  ticketMaxOpenPerAgent?: number | null;

  // The issue type a ticket with none routes on.
  @IsOptional()
  @IsIn([...ISSUE_TYPES], { message: 'Default issue type must be Technical, Functional or Other' })
  defaultIssueType?: string;

  // Technical Assistance Categories on or off (client request).
  @IsOptional() @IsBoolean() techAssistanceEnabled?: boolean;

  // Whether the Clients import sends its new customer admins their welcome email.
  @IsOptional() @IsBoolean() welcomeEmailsOnImport?: boolean;

  // Technical leads per product line (client request): any active internal
  // staff user, checked in ClientsService.update. null clears one.
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() technicalLeadB1Id?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() technicalLeadS4PrivateId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() technicalLeadS4PublicId?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() technicalLeadS4OnPremId?: string | null;

  // Ticketing Bug Reporting (client request): who every bug report goes to —
  // any active internal staff user, checked in ClientsService.update. null clears it.
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() developerUserId?: string | null;

  // Helpdesk email: CC'd on every ticket email. An empty string clears it.
  @IsOptional()
  @ValidateIf((_o, v) => v !== '' && v !== null)
  @IsEmail({}, { message: 'Enter a valid helpdesk email' })
  helpdeskEmail?: string | null;
}
