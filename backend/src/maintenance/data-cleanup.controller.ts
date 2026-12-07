import { Body, Controller, Get, Param, Post, Request, UseGuards } from '@nestjs/common';
import { ArrayNotEmpty, IsArray, IsIn, IsNotEmpty, IsObject, IsString } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { DataCleanupService } from './data-cleanup.service';
import { CLEANUP_KEYS, type CleanupKey } from './data-cleanup';

export class RunCleanupDto {
  @IsArray()
  @ArrayNotEmpty()
  @IsIn(CLEANUP_KEYS, { each: true })
  items: CleanupKey[];

  /** item → the phrase typed to confirm it. */
  @IsObject()
  confirmations: Record<string, string>;

  @IsString()
  @IsNotEmpty()
  password: string;
}

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('SuperAdmin')
@Controller('api/super-admin/data-cleanup')
export class DataCleanupController {
  constructor(private cleanup: DataCleanupService) {}

  @Get()
  organizations() {
    return this.cleanup.organizations();
  }

  @Get(':clientId')
  summary(@Param('clientId') clientId: string) {
    return this.cleanup.summary(clientId);
  }

  @Post(':clientId')
  run(@Param('clientId') clientId: string, @Body() dto: RunCleanupDto, @Request() req: { user: { id: string } }) {
    return this.cleanup.run(clientId, req.user.id, dto);
  }
}
