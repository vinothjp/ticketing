import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { LeaveController } from './leave.controller';
import { LeaveService } from './leave.service';

@Module({
  imports: [NotificationsModule],
  providers: [LeaveService],
  controllers: [LeaveController],
})
export class LeaveModule {}
