import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateCommentDto {
  /** Optional when files are attached; one or the other is required (checked in the service). */
  @IsOptional() @IsString() @MaxLength(10000) body?: string;
  /** Omit for a comment on the ticket itself; set to comment on one of its tasks. */
  @IsOptional() @IsString() taskId?: string;
}
