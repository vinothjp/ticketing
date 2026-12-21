import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from './roles.decorator';
import { withImpliedRoles } from './implied-roles';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const { user } = context.switchToHttp().getRequest<{ user: { roles: string[]; clientId?: string | null } }>();
    // SuperAdmin is the platform role: only a user with no tenant holds it. Role NAMES come from the token, and a tenant
    // Admin could create a role called "SuperAdmin" and assign it to themselves — that granted every super-admin route,
    // every tenant and Data Cleanup (audit 2026-12-21, same chain as eTrack C1). A tenant user's "SuperAdmin" counts for nothing.
    const roles = (user?.roles ?? []).filter((r) => r !== 'SuperAdmin' || user?.clientId == null);
    // A Manager holds every right of an agent (Viewer) — see implied-roles.ts.
    const allowed = withImpliedRoles(roles).some((role) => requiredRoles.includes(role));
    if (!allowed) throw new ForbiddenException('Insufficient role');
    return true;
  }
}
