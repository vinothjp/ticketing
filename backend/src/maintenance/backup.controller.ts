import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { BackupService } from './backup.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('Admin', 'SuperAdmin')
@Controller('api/backups')
export class BackupController {
  constructor(private backups: BackupService) {}

  @Get()
  list() {
    return this.backups.list();
  }

  @Post()
  create() {
    return this.backups.create();
  }
}
