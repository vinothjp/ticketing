import { Module } from '@nestjs/common';
import { SspTicketsController } from './ssp-tickets.controller';
import { SspTicketsService } from './ssp-tickets.service';

@Module({
  providers: [SspTicketsService],
  controllers: [SspTicketsController],
})
export class SspTicketsModule {}
