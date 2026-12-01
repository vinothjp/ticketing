import { Type } from 'class-transformer';
import { IsArray, IsNotEmpty, IsString, ValidateNested } from 'class-validator';

/** One category and its technical consultants in priority order — the first is the head. */
export class TechCategoryDto {
  @IsString() @IsNotEmpty() category!: string;
  @IsArray() @IsString({ each: true }) userIds!: string[];
}

/** Replaces which categories apply to a product, and who covers each. */
export class SetProductTechDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => TechCategoryDto)
  categories!: TechCategoryDto[];
}

/** Replaces one client product's technical consultants. */
export class SetCustomerTechDto {
  @IsString() @IsNotEmpty() productId!: string;

  @IsArray() @ValidateNested({ each: true }) @Type(() => TechCategoryDto)
  categories!: TechCategoryDto[];
}
