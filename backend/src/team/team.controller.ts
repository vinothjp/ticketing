import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { TeamService } from './team.service';

type AuthedRequest = { user: { id: string; clientId: string } };

// Always the caller's own line — there is no id to ask about someone else's team.
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/team')
export class TeamController {
  constructor(private team: TeamService) {}

  @Get('access')
  access(@Request() req: AuthedRequest) {
    return this.team.access(req.user.clientId, req.user.id);
  }

  /** The tickets of the clients the caller is account manager / project manager of. */
  @Get('clients')
  clientTickets(@Request() req: AuthedRequest, @Query('scope') scope?: string) {
    return this.team.clientTickets(req.user.clientId, req.user.id, scope);
  }

  @Get()
  overview(@Request() req: AuthedRequest) {
    return this.team.overview(req.user.clientId, req.user.id);
  }
}
