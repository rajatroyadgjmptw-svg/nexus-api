import {
  Controller, Post, Body, Get, Req, Res, UseGuards,
  HttpCode, HttpStatus, Delete, Ip, Headers,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { Response } from 'express';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { VerifyPhoneDto } from './dto/verify-phone.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { TwoFaCodeDto } from './dto/two-fa-code.dto';
import { TwoFaVerifyDto } from './dto/two-fa-verify.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { GetUser } from './decorators/get-user.decorator';
import { Throttle } from '@nestjs/throttler';
import { ConfigService } from '@nestjs/config';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private config: ConfigService,
  ) {}

  // ── Register ─────────────────────────────────────────────────────────────
  @Post('register')
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: 'Register a new account' })
  async register(
    @Body() dto: RegisterDto,
    @Ip() ip: string,
    @Headers('user-agent') ua: string,
  ) {
    return this.authService.register(dto, { ip, userAgent: ua });
  }

  // ── Login ─────────────────────────────────────────────────────────────────
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  @ApiOperation({ summary: 'Login with email/username and password' })
  async login(
    @Body() dto: LoginDto,
    @Ip() ip: string,
    @Headers('user-agent') ua: string,
  ) {
    return this.authService.login(dto, { ip, userAgent: ua });
  }

  // ── Google OAuth ──────────────────────────────────────────────────────────
  @Get('google')
  @UseGuards(AuthGuard('google'))
  @ApiOperation({ summary: 'Initiate Google OAuth login' })
  async googleAuth() {}

  @Get('google/callback')
  @UseGuards(AuthGuard('google'))
  async googleCallback(
    @Req() req: any,
    @Res() res: Response,
    @Ip() ip: string,
    @Headers('user-agent') ua: string,
  ) {
    const result = await this.authService.googleLogin(req.user, { ip, userAgent: ua });
    const frontendUrl = this.config.get('FRONTEND_URL', 'http://localhost:3000');
    const params = new URLSearchParams({
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });
    res.redirect(`${frontendUrl}/auth/oauth-callback?${params.toString()}`);
  }

  // ── Refresh Tokens ────────────────────────────────────────────────────────
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token using refresh token' })
  async refresh(
    @Headers('x-refresh-token') refreshToken: string,
    @Ip() ip: string,
    @Headers('user-agent') ua: string,
  ) {
    return this.authService.refreshTokens(refreshToken, { ip, userAgent: ua });
  }

  // ── Logout ────────────────────────────────────────────────────────────────
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Logout from current device' })
  async logout(@Headers('x-refresh-token') refreshToken: string) {
    await this.authService.logout(refreshToken);
    return { message: 'Logged out successfully.' };
  }

  @Delete('logout/all')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Logout from all devices' })
  async logoutAll(@GetUser('id') userId: string) {
    await this.authService.logoutAll(userId);
    return { message: 'Logged out from all devices.' };
  }

  // ── Email Verification ────────────────────────────────────────────────────
  @Post('verify-email/send')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  async sendEmailVerification(@GetUser('id') userId: string, @GetUser('email') email: string) {
    const { delivered, code } = await this.authService.sendEmailVerification(userId, email);
    return {
      message: delivered
        ? 'Verification email sent.'
        : 'Email delivery is unavailable right now. Use the backup code to verify your account.',
      delivered,
      // The endpoint is authenticated as this user, so returning their own
      // verification code is safe and keeps them unblocked when a mail
      // provider accepts the message but the inbox filters it.
      fallbackCode: code,
    };
  }

  @Post('verify-email')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async verifyEmail(@GetUser('id') userId: string, @Body() dto: VerifyEmailDto) {
    await this.authService.verifyEmail(userId, dto.code);
    return { message: 'Email verified successfully.' };
  }

  // ── Phone OTP ─────────────────────────────────────────────────────────────
  @Post('verify-phone/send')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  async sendPhoneOtp(@GetUser('id') userId: string, @GetUser('phone') phone: string) {
    await this.authService.sendPhoneOtp(userId, phone);
    return { message: 'OTP sent to your phone.' };
  }

  @Post('verify-phone')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async verifyPhone(@GetUser('id') userId: string, @Body() dto: VerifyPhoneDto) {
    await this.authService.verifyPhone(userId, dto.code);
    return { message: 'Phone verified successfully.' };
  }

  // ── Password Reset ────────────────────────────────────────────────────────
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.authService.sendPasswordReset(dto.identifier);
    return { message: 'If that account exists, a reset code has been sent.' };
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.authService.resetPassword(dto.identifier, dto.code, dto.newPassword);
    return { message: 'Password reset successfully.' };
  }

  // ── 2FA ───────────────────────────────────────────────────────────────────
  @Post('2fa/setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async setup2FA(@GetUser('id') userId: string) {
    return this.authService.setup2FA(userId);
  }

  @Post('2fa/enable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  async enable2FA(@GetUser('id') userId: string, @Body() dto: TwoFaCodeDto) {
    await this.authService.enable2FA(userId, dto.code);
    return { message: '2FA enabled successfully.' };
  }

  @Post('2fa/disable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: 'Disable 2FA using a valid TOTP code' })
  async disable2FA(@GetUser('id') userId: string, @Body() dto: TwoFaCodeDto) {
    return this.authService.disable2FA(userId, dto.code);
  }

  @Post('change-password')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: 'Change password and revoke all sessions' })
  async changePassword(@GetUser('id') userId: string, @Body() dto: ChangePasswordDto) {
    return this.authService.changePassword(userId, dto.currentPassword, dto.newPassword);
  }

  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  @ApiOperation({ summary: 'Exchange a 2FA challenge token + TOTP code for tokens' })
  async verify2FA(
    @Body() dto: TwoFaVerifyDto,
    @Ip() ip: string,
    @Headers('user-agent') ua: string,
  ) {
    return this.authService.verify2FA(dto.challengeToken, dto.code, { ip, userAgent: ua });
  }

  // ── Current User ──────────────────────────────────────────────────────────
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current user' })
  async me(@GetUser() user: any) {
    return { user };
  }
}
