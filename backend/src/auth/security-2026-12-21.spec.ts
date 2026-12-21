// Audit 2026-12-21 (TASMAC-class sweep): SuperAdmin by role name, devToken reset leak, no limiter on public auth routes.
import { ForbiddenException, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as bcrypt from 'bcryptjs';
import { AuthService } from './auth.service';
import { RolesGuard } from './roles.guard';
import { RolesService } from '../roles/roles.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { JwtService } from '@nestjs/jwt';
import type { ConfigService } from '@nestjs/config';
import type { MailerService } from '../mail/mailer.service';

const ctx = (user: unknown) =>
  ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as any;
const guard = (required: string[]) => new RolesGuard({ getAllAndOverride: () => required } as unknown as Reflector);

describe('RolesGuard: SuperAdmin is the platform role only', () => {
  it('a tenant user holding a role NAMED SuperAdmin is refused super-admin routes', () => {
    expect(() => guard(['SuperAdmin']).canActivate(ctx({ roles: ['Admin', 'SuperAdmin'], clientId: 'tenant-1' }))).toThrow(ForbiddenException);
  });
  it('the real SuperAdmin (no tenant) passes', () => {
    expect(guard(['SuperAdmin']).canActivate(ctx({ roles: ['SuperAdmin'], clientId: null }))).toBe(true);
  });
  it("a tenant Admin still passes @Roles('Admin', 'SuperAdmin') routes as Admin", () => {
    expect(guard(['Admin', 'SuperAdmin']).canActivate(ctx({ roles: ['Admin', 'SuperAdmin'], clientId: 'tenant-1' }))).toBe(true);
  });
  it('Manager still implies Viewer', () => {
    expect(guard(['Viewer']).canActivate(ctx({ roles: ['Manager'], clientId: 'tenant-1' }))).toBe(true);
  });
});

describe('RolesService: reserved names', () => {
  const prisma = {
    role: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'r' }),
      update: jest.fn().mockResolvedValue({ id: 'r' }),
    },
  } as unknown as PrismaService;
  const svc = new RolesService(prisma);
  it.each(['SuperAdmin', 'superadmin', ' Super Admin ', 'ADMIN'])('create %p is refused', async (name) => {
    await expect(svc.create({ name } as any, 'tenant-1', 'u')).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('an ordinary name is created', async () => {
    await expect(svc.create({ name: 'Team Lead' } as any, 'tenant-1', 'u')).resolves.toEqual({ id: 'r' });
  });
  it('renaming a role to SuperAdmin is refused', async () => {
    (prisma.role.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'r', name: 'Team Lead', clientId: 'tenant-1' });
    await expect(svc.update('r', { name: 'SuperAdmin' } as any, 'tenant-1', 'u')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

function auth(user: Record<string, unknown> | null, mailConfigured: boolean) {
  const prisma = {
    user: {
      findFirst: jest.fn().mockResolvedValue(user),
      findUnique: jest.fn().mockResolvedValue(user),
      update: jest.fn().mockResolvedValue(user),
    },
    client: { findUnique: jest.fn().mockResolvedValue({ status: 'ACTIVE', license: { status: 'ACTIVE', expiryDate: new Date(Date.now() + 864e5) } }) },
  } as unknown as PrismaService;
  const mailer = { isConfigured: jest.fn().mockResolvedValue(mailConfigured), sendPasswordResetEmail: jest.fn() } as unknown as MailerService;
  const config = { get: jest.fn() } as unknown as ConfigService;
  return new AuthService(prisma, { sign: () => 'jwt' } as unknown as JwtService, config, mailer);
}
const staff = { id: 'u1', username: 'agent1', email: 'a@example.com', passwordHash: bcrypt.hashSync('right', 4), isActive: true, clientId: 'tenant-1', userRoles: [] };

describe('forgot-password never hands the reset token back', () => {
  it('no SMTP anywhere: generic answer, no devToken', async () => {
    const res: any = await auth(staff, false).forgotPassword({ email: 'a@example.com' } as any, '1.1.1.1');
    expect(res).toEqual({ message: 'If that email exists, a reset link has been sent.' });
    expect(JSON.stringify(res)).not.toMatch(/devToken/);
  });
  it('a 4th request for one address within 15 min is 429 (mail-bomb brake)', async () => {
    const svc = auth(staff, true);
    for (let i = 0; i < 3; i++) await svc.forgotPassword({ email: 'a@example.com' } as any, `10.0.0.${i}`);
    await expect(svc.forgotPassword({ email: 'A@example.com ' } as any, '10.0.0.9')).rejects.toBeInstanceOf(HttpException);
  });
});

describe('login brake: failures per account', () => {
  it('10 wrong passwords lock the account for the window, from any IP', async () => {
    const svc = auth(staff, true);
    for (let i = 0; i < 10; i++)
      await expect(svc.login({ username: 'agent1', password: 'wrong' } as any, `198.51.100.${i}`)).rejects.toThrow('Invalid credentials');
    await expect(svc.login({ username: 'agent1', password: 'right' } as any, '203.0.113.1')).rejects.toMatchObject({ status: 429 });
  });
  it('a success before the cap clears the count', async () => {
    const svc = auth(staff, true);
    for (let i = 0; i < 9; i++) await expect(svc.login({ username: 'agent1', password: 'wrong' } as any, '1.1.1.1')).rejects.toThrow();
    await svc.login({ username: 'agent1', password: 'right' } as any, '1.1.1.1');
    for (let i = 0; i < 9; i++) await expect(svc.login({ username: 'agent1', password: 'wrong' } as any, '1.1.1.1')).rejects.toThrow('Invalid credentials');
  });
});
