import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class RequestTechAssistanceDto {
  @IsString() @IsNotEmpty() category: string;
  @IsString() @IsNotEmpty() consultantUserId: string;
}

export class TechConsultantDto {
  @IsString() @IsNotEmpty() consultantUserId: string;
}

export class ReopenTechAssistanceDto {
  @IsString() @IsNotEmpty() note: string;
  @IsOptional() @IsString() consultantUserId?: string;
}
