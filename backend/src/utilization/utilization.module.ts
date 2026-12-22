import { Module } from '@nestjs/common';
import { UtilizationController } from './utilization.controller';
import { UtilizationService } from './utilization.service';

@Module({ providers: [UtilizationService], controllers: [UtilizationController] })
export class UtilizationModule {}
