import { Module } from '@nestjs/common';
import { TicketsModule } from '../tickets/tickets.module';
import { ActivityModule } from '../activity/activity.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ResourcePlannerController } from './resource-planner.controller';
import { ResourcePlannerService } from './resource-planner.service';

@Module({
  imports: [TicketsModule, ActivityModule, NotificationsModule],
  providers: [ResourcePlannerService],
  controllers: [ResourcePlannerController],
})
export class ResourcePlannerModule {}
