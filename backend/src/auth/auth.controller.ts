import {
  Controller,
  Post,
  Get,
  Body,
  UseGuards,
  Request,
  Param,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { CheckPermissionDto } from './dto/check-permission.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import { RedeemQrDto } from './dto/redeem-qr.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { JwtAuthGuard } from './jwt-auth.guard';
import { clientIp } from './auth-limiter';

@Controller('api/auth')
export class AuthController {
  constructor(private authService: AuthService) {}

  @Post('login')
  login(@Body() dto: LoginDto, @Request() req: Parameters<typeof clientIp>[0]) {
    return this.authService.login(dto, clientIp(req));
  }

  @Post('verify-otp')
  verifyOtp(@Body() dto: VerifyOtpDto) {
    return this.authService.verifyOtp(dto);
  }

  // Sign in on mobile: the website shows a QR (profile menu), the app redeems it.
  @UseGuards(JwtAuthGuard)
  @Post('qr-login')
  createQrLogin(@Request() req: { user: { id: string } }) {
    return this.authService.createQrLogin(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('qr-login/:id')
  qrLoginStatus(@Param('id') id: string, @Request() req: { user: { id: string } }) {
    return this.authService.qrLoginStatus(id, req.user.id);
  }

  // Public: the code itself is the credential.
  @Post('qr-login/redeem')
  redeemQrLogin(@Body() dto: RedeemQrDto) {
    return this.authService.redeemQrLogin(dto.token);
  }

  // Public: the refresh token is the credential. Used by the mobile app only —
  // the website never calls it, so its sessions still end when the access
  // token expires.
  @Post('refresh')
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refresh(dto.refreshToken);
  }

  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto, @Request() req: Parameters<typeof clientIp>[0]) {
    return this.authService.forgotPassword(dto, clientIp(req));
  }

  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto, @Request() req: Parameters<typeof clientIp>[0]) {
    return this.authService.resetPassword(dto, clientIp(req));
  }

  @UseGuards(JwtAuthGuard)
  @Get('me/permissions')
  getMyPermissions(@Request() req: { user: { id: string } }) {
    return this.authService.getMyPermissions(req.user.id);
  }

  /** The signed-in user's display details, read live — the header's profile chip. */
  @UseGuards(JwtAuthGuard)
  @Get('me/profile')
  getMyProfile(@Request() req: { user: { id: string } }) {
    return this.authService.getMyProfile(req.user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Get('me/client')
  getMyClient(@Request() req: { user: { clientId: string | null; customerCompanyId?: string | null } }) {
    return this.authService.getMyClient(req.user.clientId, req.user.customerCompanyId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('change-password')
  changePassword(
    @Request() req: { user: { id: string } },
    @Body() dto: ChangePasswordDto,
  ) {
    return this.authService.changePassword(req.user.id, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('permissions/check')
  checkPermission(
    @Request() req: { user: { id: string } },
    @Body() dto: CheckPermissionDto,
  ) {
    return this.authService.checkPermission(req.user.id, dto.formName, dto.action);
  }
}
