import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './attendance.service';
import { FaceMatchService } from './face-match.service';
import { FaceCheckService } from './face-check.service';

@Module({
  imports: [NotificationsModule],
  providers: [AttendanceService, FaceMatchService, FaceCheckService],
  // Travel runs the face check on a Marketing employee's first trip of the day.
  exports: [FaceCheckService],
  controllers: [AttendanceController],
})
export class AttendanceModule {}
