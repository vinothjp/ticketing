import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { BUG_SEVERITIES, DEVELOPER_STATUSES } from '../bug-status';

/** Multipart (screenshots in `files`), so every value arrives as a string. */
export class CreateBugReportDto {
  @IsString() @IsNotEmpty({ message: 'Subject is required' }) @MaxLength(200)
  subject: string;

  @IsString() @IsNotEmpty({ message: 'Description is required' }) @MaxLength(10000)
  description: string;

  @IsString() @IsNotEmpty({ message: 'Say which screen or page the bug is on' }) @MaxLength(200)
  screen: string;

  @IsIn([...BUG_SEVERITIES], { message: 'Severity must be Low, Medium, High or Critical' })
  severity: string;
}

export class BugStatusDto {
  @IsIn(DEVELOPER_STATUSES, { message: 'Status must be Open, In Progress or Fixed' })
  status: string;

  /** The fix notes — required to move to Fixed (the Resolution tab's Mark as fixed). */
  @IsOptional() @IsString() @MaxLength(10000)
  resolution?: string;
}

export class ReopenBugDto {
  @IsString() @IsNotEmpty({ message: 'Give the reason for reopening' }) @MaxLength(2000)
  reason: string;
}

export class BugCommentDto {
  @IsOptional() @IsString() @MaxLength(5000)
  body?: string;

  /** CHAT (default) = in-app only; EMAIL = also emailed to the other side, like a ticket's Email reply. */
  @IsOptional() @IsIn(['CHAT', 'EMAIL'], { message: 'Channel must be Chat or Email' })
  channel?: string;
}
