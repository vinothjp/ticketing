import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { TicketsService, type TicketViewer } from './tickets.service';

/**
 * A manager who sees a ticket only because someone reporting to them is on it
 * may read it, comment, chat and reassign within their team — nothing else
 * (client request). Many ticket writes are gated by visibility alone, so this
 * refuses them all in one place: a new route under `api/tickets/:id` is closed
 * to such a viewer until it is listed here. A client's account manager who
 * sees a ticket only for that reason may change nothing at all.
 */
@Injectable()
export class TeamViewerInterceptor implements NestInterceptor {
  constructor(private tickets: TicketsService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<{
      method: string; path: string; user?: TicketViewer & { clientId?: string | null };
    }>();
    const match = /^\/api\/tickets\/([^/]+)(?:\/(.*))?$/i.exec(req.path);
    if (!match || !req.user?.clientId || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next.handle();
    const [, ticketId, rest = ''] = match;
    const sub = rest.replace(/\/+$/, '').toLowerCase();
    const allowed =
      sub === 'comments' || sub.startsWith('comments/')
      || (sub === 'messages' && req.method === 'POST') // the service keeps this to the Chat
      || (sub === 'technicians' && req.method === 'PUT'); // the service keeps this to their team
    // One exception for both (client request, 2026-12-29): whoever plans the
    // ticket's work — its client's account manager, a Manager over its agent —
    // may add a task to it (the Resource planner and the Tasks tab). Only the
    // create: every other task write stays closed to them.
    if (sub === 'tasks' && req.method === 'POST'
      && (await this.tickets.plansTicketTasks(ticketId, req.user.clientId, req.user))) {
      return next.handle();
    }
    // Changing the module is the one thing the account manager does on their
    // clients' tickets: they change it directly and decide the requests
    // (client request, 2026-12-29). `TicketsService.changeModule` and the
    // decision methods check who may.
    if (sub === 'change-module' || sub === 'module-change' || sub.startsWith('module-change/')) return next.handle();
    // Otherwise the client's account manager reads their clients' tickets and
    // changes nothing (client request) — not even the Chat.
    if (await this.tickets.isAccountOnlyViewer(ticketId, req.user.clientId, req.user)) {
      throw new ForbiddenException("You can read this client's tickets as their account manager, not change them");
    }
    if (!allowed && (await this.tickets.isTeamOnlyViewer(ticketId, req.user.clientId, req.user))) {
      throw new ForbiddenException(
        "This is your team member's ticket — you can read it, comment, chat and reassign it within your team",
      );
    }
    return next.handle();
  }
}
