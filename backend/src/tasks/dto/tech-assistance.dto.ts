import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class RequestTechAssistanceDto {
  @IsString() @IsNotEmpty() category: string;
  /** Ignored: a category always goes to its lead (the client product's starred head). */
  @IsOptional() @IsString() consultantUserId?: string;
}

export class TechConsultantDto {
  @IsString() @IsNotEmpty() consultantUserId: string;
}

export class ReopenTechAssistanceDto {
  @IsString() @IsNotEmpty() note: string;
  @IsOptional() @IsString() consultantUserId?: string;
}
