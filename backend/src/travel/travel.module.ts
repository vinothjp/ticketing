import { Module } from '@nestjs/common';
import { AttendanceModule } from '../attendance/attendance.module';
import { TravelController } from './travel.controller';
import { TravelService } from './travel.service';

@Module({
  imports: [AttendanceModule],
  providers: [TravelService],
  controllers: [TravelController],
  exports: [TravelService],
})
export class TravelModule {}
