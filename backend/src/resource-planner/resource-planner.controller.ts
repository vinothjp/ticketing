import { Body, Controller, Get, Param, Patch, Put, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { ResourcePlannerService, type PlannerActor } from './resource-planner.service';
import { PlanTaskDto, PlannerTemplateDto } from './dto/planner.dto';

type AuthedRequest = { user: PlannerActor };

/** The Resource planner (client request) — internal staff only; the template is the Admins'. */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard, RolesGuard)
@Controller('api/resource-planner')
export class ResourcePlannerController {
  constructor(private readonly planner: ResourcePlannerService) {}

  @Get('template')
  template(@Request() req: AuthedRequest) {
    return this.planner.getTemplate(req.user.clientId);
  }

  @Put('template')
  @Roles('Admin')
  saveTemplate(@Request() req: AuthedRequest, @Body() dto: PlannerTemplateDto) {
    return this.planner.saveTemplate(req.user.clientId, dto);
  }

  /** The open tickets the Tickets list's planner offers to plan (client request). */
  @Get('tickets')
  openTickets(@Request() req: AuthedRequest) {
    return this.planner.openTickets(req.user);
  }

  /** One day's board: `date` = YYYY-MM-DD (else the day of the instant `at`, else today), `ticketId` = the ticket it was opened from. */
  @Get()
  board(
    @Request() req: AuthedRequest, @Query('date') date?: string, @Query('ticketId') ticketId?: string, @Query('at') at?: string,
    @Query('customerCompanyId') customerCompanyId?: string, @Query('moduleId') moduleId?: string,
    @Query('mine') mine?: string,
    // "Assign to technical team" (client request): the rows become the technical roster, of one category or all.
    @Query('tech') tech?: string, @Query('category') category?: string,
  ) {
    return this.planner.board(req.user, date, ticketId, at, customerCompanyId, moduleId, mine === '1', tech === '1', category || null);
  }

  /** Places or moves a task's block on its assignee's row. */
  @Patch('tasks/:taskId')
  plan(@Request() req: AuthedRequest, @Param('taskId') taskId: string, @Body() dto: PlanTaskDto) {
    return this.planner.plan(req.user, taskId, dto);
  }
}
