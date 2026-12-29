import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

export class ChangeModuleDto {
  @IsString() @IsNotEmpty() moduleId: string;
  /** Why — required when the change goes for approval (see `TicketsService.changeModule`). */
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}

export class RejectModuleChangeDto {
  @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}
