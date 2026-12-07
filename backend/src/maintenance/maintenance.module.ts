import { Module } from '@nestjs/common';
import { BackupController } from './backup.controller';
import { BackupService } from './backup.service';
import { DataCleanupController } from './data-cleanup.controller';
import { DataCleanupService } from './data-cleanup.service';

@Module({
  controllers: [BackupController, DataCleanupController],
  providers: [BackupService, DataCleanupService],
})
export class MaintenanceModule {}
