import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';

export class EmailFieldRefDto {
  @IsString() key!: string;
  @IsString() label!: string;
  @IsOptional() @IsString() value?: string;
}

export class EmailSectionDto {
  @IsString() title!: string;
  @IsString() body!: string;
}

export class SaveEmailTemplateDto {
  @IsString() subject!: string;
  @IsString() intro!: string;
  @IsOptional() @IsString() tableHeading?: string | null;
  @IsArray() @ValidateNested({ each: true }) @Type(() => EmailFieldRefDto) fields!: EmailFieldRefDto[];
  @IsArray() @ValidateNested({ each: true }) @Type(() => EmailSectionDto) sections!: EmailSectionDto[];
  @IsOptional() @IsString() outro?: string | null;
  @IsOptional() @IsString() thanks?: string | null;
  @IsOptional() @IsString() signOff?: string | null;
  @IsOptional() @IsString() linkLabel?: string | null;
}

export class PreviewEmailTemplateDto extends SaveEmailTemplateDto {
  @IsString() recipient!: string;
  @IsOptional() @IsString() variant?: string;
}
