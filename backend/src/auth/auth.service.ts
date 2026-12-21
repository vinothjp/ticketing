import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { MailerService } from '../mail/mailer.service';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { AuthLimiter, LIMITS } from './auth-limiter';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Public-route brakes (audit 2026-12-21): see auth-limiter.ts. */
  private readonly limiter = new AuthLimiter();

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private config: ConfigService,
    private mailer: MailerService,
  ) {}

  // Pending OTP challenges: challengeId → userId (in-memory, lives alongside
  // the OTP service's own store — this side just remembers WHO the challenge
  // was for so verify-otp can issue their JWT without a second password prompt).
  private otpChallenges = new Map<string, { userId: string; expiresAt: number }>();

  // "Sign in on mobile" QR codes (client request): id → the code's state. In
  // memory, like the OTP challenges — a code lives two minutes, so a restart
  // only means showing a new one. Only a hash of the secret is kept.
  private qrCodes = new Map<string, { tokenHash: string; userId: string; expiresAt: number; usedAt?: number }>();
  private static readonly QR_TTL_MS = 2 * 60 * 1000;

  async login(dto: LoginDto, ip = 'unknown') {
    // A username must be typed exactly as saved — capitals count. Creating a user
    // already treats `vinoth` and `Vinoth` as different accounts, and a
    // case-insensitive login matched both and checked the password against
    // whichever came first, so the newer one could never sign in. An email is
    // still matched ignoring case: a mailbox address is not case-sensitive.
    // Surrounding spaces are dropped: a phone keyboard adds one after an
    // autocompleted email, which then matched nobody.
    const login = dto.username.trim();
    // Failed sign-ins only: an office shares one address, so counting every login per IP would lock it out at shift start.
    const acctKey = `login:acct:${login.toLowerCase()}`, ipKey = `login:ip:${ip}`;
    this.limiter.check(acctKey, LIMITS.loginFailsPerAccount);
    this.limiter.check(ipKey, LIMITS.loginFailsPerIp);
    const include = { userRoles: { include: { role: true } } } as const;
    const user =
      (await this.prisma.user.findFirst({ where: { username: login, isActive: true }, include })) ??
      (await this.prisma.user.findFirst({
        where: { email: { equals: login, mode: 'insensitive' }, isActive: true },
        include,
      }));

    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      this.limiter.bump(acctKey);
      this.limiter.bump(ipKey);
      throw new UnauthorizedException('Invalid credentials');
    }
    this.limiter.clear(acctKey);

    await this.assertOrganizationActive(user.clientId);

    const roles = user.userRoles.map((ur) => ur.role.name);
    const isSuperAdmin = roles.includes('SuperAdmin');

    // ── SuperAdmin 2FA gate ─────────────────────────────────
    // Fails closed: no code sent = no sign-in. SUPER_ADMIN_OTP=false is the
    // only bypass (break-glass for a dead mail server).
    if (isSuperAdmin && this.config.get('SUPER_ADMIN_OTP') !== 'false') {
      if (!this.isOtpServiceConfigured()) {
        throw new ServiceUnavailableException(
          'Super Admin sign-in needs an emailed code, but the OTP service is not configured.',
        );
      }
      const challenge = await this.requestOtp(user.email, user.username ?? user.name ?? 'Super Admin');
      if (!challenge?.challengeId) {
        this.logger.error('OTP send failed — SuperAdmin sign-in refused');
        throw new ServiceUnavailableException(
          'Could not send the Super Admin sign-in code. Check the OTP service and its SMTP settings.',
        );
      }
      // Remember the user behind this challenge so verify-otp can issue tokens
      this.otpChallenges.set(challenge.challengeId, {
        userId: user.id,
        expiresAt: Date.now() + 6 * 60 * 1000, // 6 min (slightly longer than OTP TTL)
      });
      return {
        requiresOtp: true,
        challengeId: challenge.challengeId,
        otpSentTo: this.maskEmail(user.email),
      };
    }

    return this.issueTokens(user, roles);
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const pending = this.otpChallenges.get(dto.challengeId);
    if (!pending || Date.now() > pending.expiresAt) {
      this.otpChallenges.delete(dto.challengeId);
      throw new UnauthorizedException('Challenge expired or not found — please log in again');
    }

    const result = await this.callOtpService('/otp/verify', {
      challengeId: dto.challengeId,
      otp: dto.otp,
    });

    if (!result || !result.valid) {
      const msg = result?.attemptsLeft != null
        ? `Invalid code. ${result.attemptsLeft} attempt(s) left.`
        : result?.error || 'Invalid code';
      // If attempts exhausted, clean up our side too
      if (result?.attemptsLeft === 0) {
        this.otpChallenges.delete(dto.challengeId);
      }
      throw new UnauthorizedException(msg);
    }

    // OTP verified — issue tokens
    this.otpChallenges.delete(dto.challengeId);

    const user = await this.prisma.user.findUnique({
      where: { id: pending.userId },
      include: { userRoles: { include: { role: true } } },
    });

    if (!user || !user.isActive) throw new UnauthorizedException('Account is inactive or no longer exists');

    const roles = user.userRoles.map((ur) => ur.role.name);
    // The challenge only ever vouches for a SuperAdmin sign-in
    if (!roles.includes('SuperAdmin')) throw new UnauthorizedException('Not authorized');
    return this.issueTokens(user, roles);
  }

  /** A tenant user signs in only while their organization and its licence are active. */
  private async assertOrganizationActive(clientId: string | null) {
    if (!clientId) return;
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      include: { license: true },
    });
    if (!client || client.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your organization access is suspended');
    }
    const license = client.license;
    if (!license || license.status !== 'ACTIVE' || license.expiryDate < new Date()) {
      throw new UnauthorizedException('Your organization license is inactive or has expired');
    }
  }

  // ── Sign in on mobile (QR) ────────────────────────────────
  // A signed-in user shows a QR code (profile menu); the mobile app scans it
  // and redeems its secret for the same tokens a password login gives. A code
  // works once, for two minutes, and only the newest one per user is live. Not
  // for a Super Admin, whose sign-in needs the emailed code.

  private qrHash(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private sweepQrCodes() {
    const now = Date.now();
    for (const [id, c] of this.qrCodes) if (c.expiresAt < now - 60_000) this.qrCodes.delete(id);
  }

  private async qrUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { userRoles: { include: { role: true } } },
    });
    if (!user || !user.isActive) throw new UnauthorizedException('Account is inactive or no longer exists');
    const roles = user.userRoles.map((ur) => ur.role.name);
    if (roles.includes('SuperAdmin')) {
      throw new BadRequestException('A Super Admin signs in with a password and an emailed code, not a QR code');
    }
    await this.assertOrganizationActive(user.clientId);
    return { user, roles };
  }

  async createQrLogin(userId: string) {
    this.sweepQrCodes();
    await this.qrUser(userId);
    for (const [id, c] of this.qrCodes) if (c.userId === userId && !c.usedAt) this.qrCodes.delete(id);
    const id = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + AuthService.QR_TTL_MS;
    this.qrCodes.set(id, { tokenHash: this.qrHash(token), userId, expiresAt });
    return { id, token, expiresAt: new Date(expiresAt).toISOString(), ttlSeconds: AuthService.QR_TTL_MS / 1000 };
  }

  /** Whether the code the screen is showing has been scanned yet. */
  qrLoginStatus(id: string, userId: string): { status: 'pending' | 'used' | 'expired' } {
    const c = this.qrCodes.get(id);
    if (!c || c.userId !== userId) return { status: 'expired' };
    if (c.usedAt) return { status: 'used' };
    return { status: Date.now() > c.expiresAt ? 'expired' : 'pending' };
  }

  async redeemQrLogin(token: string) {
    this.sweepQrCodes();
    const hash = this.qrHash(token);
    const code = [...this.qrCodes.values()].find((c) => c.tokenHash === hash);
    if (!code || code.usedAt || Date.now() > code.expiresAt) {
      throw new UnauthorizedException('This QR code has expired or was already used — show a new one on the website');
    }
    // Spent before anything is awaited, so two scans can't both sign in.
    code.usedAt = Date.now();
    try {
      const { user, roles } = await this.qrUser(code.userId);
      return this.issueTokens(user, roles);
    } catch (e) {
      if (e instanceof BadRequestException) throw new UnauthorizedException(e.message);
      throw e;
    }
  }

  // ── Session renewal (mobile app) ──────────────────────────
  // The mobile app stays signed in until its user logs out: it trades its
  // refresh token here for a fresh pair whenever it opens or its access token
  // runs out. The new refresh token lasts MOBILE_IDLE_DAYS, so a phone left
  // unopened that long has to sign in again. Every renewal re-reads the user,
  // so a deactivated account, a suspended organization or a lapsed licence
  // ends the session, and role changes reach the phone. The website never
  // calls this — its sessions still end with the access token.
  private static readonly MOBILE_IDLE_DAYS = 30;

  async refresh(refreshToken: string) {
    let payload: { sub?: string };
    try {
      payload = this.jwtService.verify(refreshToken, { secret: this.config.get('JWT_REFRESH_SECRET') });
    } catch {
      throw new UnauthorizedException('Your session has ended — please sign in again');
    }
    const user = payload?.sub
      ? await this.prisma.user.findUnique({
          where: { id: payload.sub },
          include: { userRoles: { include: { role: true } } },
        })
      : null;
    if (!user || !user.isActive) throw new UnauthorizedException('Account is inactive or no longer exists');
    await this.assertOrganizationActive(user.clientId);
    const roles = user.userRoles.map((ur) => ur.role.name);
    return this.issueTokens(user, roles, AuthService.MOBILE_IDLE_DAYS * 24 * 60 * 60);
  }

  // ── Token helpers ─────────────────────────────────────────
  private issueTokens(user: any, roles: string[], refreshExpiresInSeconds?: number) {
    const payload = {
      sub: user.id,
      username: user.username,
      roles,
      clientId: user.clientId,
      customerCompanyId: user.customerCompanyId,
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: this.config.get('JWT_SECRET'),
      expiresIn: this.config.get('JWT_EXPIRES_IN'),
    });

    const refreshToken = this.jwtService.sign(payload, {
      secret: this.config.get('JWT_REFRESH_SECRET'),
      expiresIn: refreshExpiresInSeconds ?? this.config.get('JWT_REFRESH_EXPIRES_IN'),
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        username: user.username,
        // Full name for the header's profile chip; null when none was entered.
        name: user.name ?? null,
        email: user.email,
        roles,
        clientId: user.clientId,
        customerCompanyId: user.customerCompanyId,
      },
    };
  }

  // ── OTP service integration ───────────────────────────────
  private isOtpServiceConfigured(): boolean {
    return !!this.config.get('OTP_SERVICE_URL') && !!this.config.get('OTP_SERVICE_API_KEY');
  }

  private async callOtpService(path: string, body: Record<string, unknown>): Promise<any> {
    const baseUrl = this.config.get('OTP_SERVICE_URL');
    const apiKey = this.config.get('OTP_SERVICE_API_KEY');
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
      return await res.json();
    } catch (err) {
      this.logger.error(`OTP service call failed: ${path}`, err instanceof Error ? err.message : err);
      return null;
    }
  }

  private async requestOtp(email: string, username: string): Promise<{ challengeId: string } | null> {
    return this.callOtpService('/otp/send', { email, username, appName: 'KT Ticketing' });
  }

  private maskEmail(email: string): string {
    const [local, domain] = email.split('@');
    return local[0] + '***@' + domain;
  }

  async forgotPassword(dto: ForgotPasswordDto, ip = 'unknown') {
    // Counted on every request, known address or not, so the 429 says nothing about who exists (and caps mail bombing).
    const mailKey = `forgot:mail:${dto.email.trim().toLowerCase()}`, ipKey = `forgot:ip:${ip}`;
    this.limiter.check(mailKey, LIMITS.forgotPerEmail);
    this.limiter.check(ipKey, LIMITS.forgotPerIp);
    this.limiter.bump(mailKey);
    this.limiter.bump(ipKey);
    // Matched ignoring case and surrounding spaces, as login matches an email —
    // `Admin@rbac.com` used to find nobody and silently send nothing.
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: dto.email.trim(), mode: 'insensitive' }, isActive: true },
    });

    // Always return success to prevent email enumeration
    if (!user) {
      return { message: 'If that email exists, a reset link has been sent.' };
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await this.prisma.user.update({
      where: { id: user.id },
      data: { resetToken: token, resetTokenExp: expiry },
    });

    // Sent like every other email: the user's organization's own mail settings,
    // else the global ones. It used to check only the global settings, so a
    // tenant with working mail of its own sent nothing when the global was off.
    if (await this.mailer.isConfigured(user.clientId)) {
      try {
        const frontendUrl = this.config.get<string>('FRONTEND_URL') ?? 'http://localhost:5173';
        const resetUrl = `${frontendUrl}/reset-password?token=${token}`;
        await this.mailer.sendPasswordResetEmail(user.email, user.username, resetUrl, user.clientId);
      } catch (err) {
        // Don't let a broken SMTP config break password reset for users —
        // log it for the Super Admin to notice and fix in the SMTP settings.
        this.logger.error('Failed to send password reset email', err instanceof Error ? err.stack : err);
      }
      return { message: 'If that email exists, a reset link has been sent.' };
    }

    // No mail configured for this user (neither their organization's nor the global one): the reset link cannot be
    // delivered. It used to come back as `devToken` in this response — anyone who knew an address could reset that
    // account (audit 2026-12-21, same hole as eTrack C2). Same answer as every other case; the token stays unusable.
    this.logger.warn(`Password reset for user ${user.id} not sent: no SMTP configured for its organization or globally`);
    return { message: 'If that email exists, a reset link has been sent.' };
  }

  async resetPassword(dto: ResetPasswordDto, ip = 'unknown') {
    const ipKey = `reset:ip:${ip}`;
    this.limiter.check(ipKey, LIMITS.resetFailsPerIp);
    const user = await this.prisma.user.findFirst({
      where: {
        resetToken: dto.token,
        resetTokenExp: { gte: new Date() },
      },
    });

    if (!user) {
      this.limiter.bump(ipKey);
      throw new BadRequestException('Invalid or expired reset token');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, resetToken: null, resetTokenExp: null },
    });

    return { message: 'Password reset successfully' };
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, updatedBy: userId },
    });

    return { message: 'Password changed successfully' };
  }

  /**
   * Name and username, read live rather than from the session saved at login,
   * so a session from before the name was sent — or a name edited since —
   * shows the current full name without signing in again.
   */
  async getMyProfile(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, name: true },
    });
  }

  async getMyClient(clientId: string | null, customerCompanyId?: string | null) {
    if (!clientId) return null;
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      // Hand-built projection: a column added to Client reaches the app only if
      // it is named here. `dateFormat` rides along because every logged-in user
      // — staff and customer contacts alike — needs it to render a date, and
      // this is the one client read they all have. `currency` likewise, so a
      // customer screen quoting money uses the tenant's currency.
      select: { name: true, logoUrl: true, dateFormat: true, timeFormat: true, currency: true, techAssistanceEnabled: true },
    });
    if (!client) return null;
    // A customer contact's header shows their own company, not the provider.
    // Kept as a separate field: `name` stays the provider's, which other
    // screens quote ("Internal Ticket / <provider>"), and the formats above
    // always follow the tenant.
    const customerCompany = customerCompanyId
      ? await this.prisma.customerCompany.findFirst({
          where: { id: customerCompanyId, clientId },
          // `status`: an inactive client's people can't raise tickets or CRs,
          // and their New buttons grey out on it.
          select: { name: true, logoUrl: true, status: true },
        })
      : null;
    return { ...client, customerCompany };
  }

  async getMyPermissions(userId: string) {
    const userRoles = await this.prisma.userRole.findMany({
      where: { userId },
      include: {
        role: {
          include: {
            formPermissions: { include: { form: true } },
          },
        },
      },
    });

    const permissions: Record<string, Record<string, boolean>> = {};

    for (const ur of userRoles) {
      for (const fp of ur.role.formPermissions) {
        const formName = fp.form.name;
        if (!permissions[formName]) {
          permissions[formName] = {
            canCreate: false,
            canUpdate: false,
            canView: false,
            canDelete: false,
            canExport: false,
            canImport: false,
          };
        }
        // Merge permissions (OR logic — if any role grants it, user has it)
        permissions[formName].canCreate = permissions[formName].canCreate || fp.canCreate;
        permissions[formName].canUpdate = permissions[formName].canUpdate || fp.canUpdate;
        permissions[formName].canView = permissions[formName].canView || fp.canView;
        permissions[formName].canDelete = permissions[formName].canDelete || fp.canDelete;
        permissions[formName].canExport = permissions[formName].canExport || fp.canExport;
        permissions[formName].canImport = permissions[formName].canImport || fp.canImport;
      }
    }

    return permissions;
  }

  async checkPermission(userId: string, formName: string, action: string) {
    const permissions = await this.getMyPermissions(userId);
    const formPerms = permissions[formName];
    if (!formPerms) return { allowed: false };

    const actionMap: Record<string, string> = {
      create: 'canCreate',
      update: 'canUpdate',
      view: 'canView',
      delete: 'canDelete',
      export: 'canExport',
      import: 'canImport',
    };

    const key = actionMap[action.toLowerCase()];
    return { allowed: key ? !!formPerms[key] : false };
  }
}
