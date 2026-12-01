import { IsNotEmpty, IsString } from 'class-validator';

export class ChangeModuleDto {
  @IsString() @IsNotEmpty() moduleId: string;
}
