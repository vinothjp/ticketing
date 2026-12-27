import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from 'class-validator';

/** One location as the Edit Client page sends it; the service checks the ranges. */
export class LocationDto {
  /** Present for a location already saved, absent for a new one. */
  @IsOptional() @IsString() id?: string;
  @IsString() @MaxLength(120) name: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string | null;
  @IsNumber({}, { message: 'Latitude must be a number' }) latitude: number;
  @IsNumber({}, { message: 'Longitude must be a number' }) longitude: number;
  @IsOptional() @IsInt({ message: 'Radius must be a whole number of metres' }) radiusMeters?: number;
}

/** The client's whole list, replacing what is stored. */
export class SetLocationsDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => LocationDto)
  locations: LocationDto[];
}
