import {
  Injectable,
  Logger,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import * as argon2 from 'argon2';
import { randomBytes, createHash } from 'crypto';
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { EmailService } from '../common/services/email.service';
import { SmsService } from '../common/services/sms.service';
import { OtpType } from '@prisma/client';

const RESERVED_USERNAMES = new Set([
  'home', 'search', 'settings', 'login', 'register', 'verify', '2fa',
  'forgot-password', 'reset-password', 'api', 'admin', 'auth', 'help',
  'support', 'about', 'terms', 'privacy', 'legal', 'explore', 'reels',
  'messages', 'music', 'notifications', 'groups', 'creator', 'ads',
  'calls', 'rooms', 'saved', 'followers', 'following', 'friends',
]);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private config: ConfigService,
    private emailService: EmailService,
    private smsService: SmsService,
  ) {}

  // ── Registration ────────────────────────────────────────────────────────
  async register(dto: RegisterDto, deviceInfo: { ip: string; userAgent: string }) {
    // Validate age (must be 13+)
    const age = this.calculateAge(new Date(dto.dateOfBirth));
    if (age < 13) {
      throw new BadRequestException('You must be at least 13 years old to register.');
    }

    // Check uniqueness
    const existingEmail = dto.email
      ? await this.prisma.user.findUnique({ where: { email: dto.email } })
      : null;
    if (existingEmail) throw new ConflictException('Email already in use.');

    const existingUsername = await this.prisma.user.findUnique({ where: { username: dto.username } });
    if (existingUsername) throw new ConflictException('Username already taken.');
    if (RESERVED_USERNAMES.has(dto.username.toLowerCase())) {
      throw new ConflictException('That username is reserved. Try another.');
    }

    const existingPhone = dto.phone
      ? await this.prisma.user.findUnique({ where: { phone: dto.phone } })
      : null;
    if (existingPhone) throw new ConflictException('Phone number already in use.');

    // Hash password
    const passwordHash = dto.password ? await argon2.hash(dto.password, { type: argon2.argon2id }) : null;

    // Create user
    const user = await this.prisma.user.create({
      data: {
        username: dto.username.toLowerCase().trim(),
        displayName: dto.displayName,
        email: dto.email?.toLowerCase(),
        phone: dto.phone,
        passwordHash,
        dateOfBirth: new Date(dto.dateOfBirth),
        country: dto.country,
        gender: dto.gender,
        bio: dto.bio,
      },
    });

    // Send verification
    if (dto.email) {
      await this.sendEmailVerification(user.id, dto.email);
    }
    if (dto.phone) {
      await this.sendPhoneOtp(user.id, dto.phone);
    }

    // Issue tokens
    const tokens = await this.generateTokens(user.id, deviceInfo);
    return { user: this.sanitizeUser(user), ...tokens };
  }

  // ── Login ───────────────────────────────────────────────────────────────
  async login(dto: LoginDto, deviceInfo: { ip: string; userAgent: string }) {
    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: dto.identifier.toLowerCase() },
          { username: dto.identifier.toLowerCase() },
          { phone: dto.identifier },
        ],
      },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    if (user.isSuspended) {
      throw new ForbiddenException('Your account has been suspended.');
    }

    const passwordValid = await argon2.verify(user.passwordHash, dto.password);
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid credentials.');
    }

    if (user.twoFaEnabled) {
      // Short-lived challenge token. It cannot be used as an access token.
      const challengeToken = this.jwt.sign(
        { sub: user.id, type: '2fa' },
        { expiresIn: '5m' },
      );
      return { requiresTwoFa: true, challengeToken };
    }

    const tokens = await this.generateTokens(user.id, deviceInfo);
    return { user: this.sanitizeUser(user), ...tokens };
  }

  // ── Google OAuth ────────────────────────────────────────────────────────
  async googleLogin(profile: any, deviceInfo: { ip: string; userAgent: string }) {
    let user = await this.prisma.user.findUnique({ where: { googleId: profile.id } });

    if (!user && profile.emails?.[0]?.value) {
      user = await this.prisma.user.findUnique({ where: { email: profile.emails[0].value } });
      if (user) {
        user = await this.prisma.user.update({ where: { id: user.id }, data: { googleId: profile.id } });
      }
    }

    if (!user) {
      // Create new Google user
      const baseUsername = profile.displayName?.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '') || 'user';
      const username = await this.generateUniqueUsername(baseUsername);

      user = await this.prisma.user.create({
        data: {
          username,
          displayName: profile.displayName || 'New User',
          email: profile.emails?.[0]?.value,
          googleId: profile.id,
          avatarUrl: profile.photos?.[0]?.value,
          emailVerified: true,
          dateOfBirth: new Date('2000-01-01'), // placeholder; prompt update
        },
      });
    }

    if (user.isSuspended) throw new ForbiddenException('Your account has been suspended.');

    const tokens = await this.generateTokens(user.id, deviceInfo);
    return { user: this.sanitizeUser(user), ...tokens };
  }

  // ── Token Management ─────────────────────────────────────────────────────
  async generateTokens(userId: string, deviceInfo: { ip: string; userAgent: string }) {
    const accessToken = this.jwt.sign(
      { sub: userId, type: 'access' },
      { expiresIn: this.config.get('JWT_ACCESS_EXPIRES_IN', '15m') },
    );

    const refreshTokenRaw = randomBytes(64).toString('hex');
    const refreshTokenHash = createHash('sha256').update(refreshTokenRaw).digest('hex');

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30);

    await this.prisma.userSession.create({
      data: {
        userId,
        tokenHash: refreshTokenHash,
        expiresAt,
        ipAddress: deviceInfo.ip,
        userAgent: deviceInfo.userAgent,
        deviceType: this.detectDeviceType(deviceInfo.userAgent),
        deviceName: this.detectDeviceName(deviceInfo.userAgent),
        lastActiveAt: new Date(),
      },
    });

    return { accessToken, refreshToken: refreshTokenRaw };
  }

  async refreshTokens(refreshTokenRaw: string, deviceInfo: { ip: string; userAgent: string }) {
    if (!refreshTokenRaw) throw new UnauthorizedException('Missing refresh token.');
    const tokenHash = createHash('sha256').update(refreshTokenRaw).digest('hex');
    const session = await this.prisma.userSession.findFirst({
      where: { tokenHash, expiresAt: { gt: new Date() } },
      include: { user: true },
    });

    if (!session || session.user.isSuspended) {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    // Rotate: revoke the old session and issue a fresh pair
    await this.prisma.userSession.delete({ where: { id: session.id } });

    return this.generateTokens(session.userId, deviceInfo);
  }

  async logout(refreshTokenRaw: string) {
    if (!refreshTokenRaw) return;
    const tokenHash = createHash('sha256').update(refreshTokenRaw).digest('hex');
    await this.prisma.userSession.deleteMany({ where: { tokenHash } });
  }

  async logoutAll(userId: string) {
    await this.prisma.userSession.deleteMany({ where: { userId } });
  }

  // ── Email Verification ───────────────────────────────────────────────────
  async sendEmailVerification(userId: string, email: string) {
    if (!email) throw new BadRequestException('No email address is on file for this account.');
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 min

    await this.prisma.otpVerification.create({
      data: { userId, type: OtpType.EMAIL_VERIFY, code, expiresAt },
    });

    try {
      await this.emailService.sendVerificationEmail(email, code);
      return { delivered: this.emailService.isConfigured, code };
    } catch (error) {
      this.logger.error(
        `Verification email to ${email} failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return { delivered: false, code };
    }
  }

  async verifyEmail(userId: string, code: string) {
    const otp = await this.prisma.otpVerification.findFirst({
      where: { userId, type: OtpType.EMAIL_VERIFY, code, verified: false, expiresAt: { gt: new Date() } },
    });
    if (!otp) throw new BadRequestException('Invalid or expired verification code.');

    await Promise.all([
      this.prisma.otpVerification.update({ where: { id: otp.id }, data: { verified: true } }),
      this.prisma.user.update({ where: { id: userId }, data: { emailVerified: true } }),
    ]);
  }

  // ── Phone OTP ────────────────────────────────────────────────────────────
  async sendPhoneOtp(userId: string, phone: string) {
    if (!phone) throw new BadRequestException('No phone number is on file for this account.');
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 min

    await this.prisma.otpVerification.create({
      data: { userId, type: OtpType.PHONE_VERIFY, code, expiresAt },
    });

    await this.smsService.sendOtp(phone, code);
  }

  async verifyPhone(userId: string, code: string) {
    const otp = await this.prisma.otpVerification.findFirst({
      where: { userId, type: OtpType.PHONE_VERIFY, code, verified: false, expiresAt: { gt: new Date() } },
    });
    if (!otp) throw new BadRequestException('Invalid or expired OTP.');

    await Promise.all([
      this.prisma.otpVerification.update({ where: { id: otp.id }, data: { verified: true } }),
      this.prisma.user.update({ where: { id: userId }, data: { phoneVerified: true } }),
    ]);
  }

  // ── Password Reset ────────────────────────────────────────────────────────
  /** Emails are stored lowercase; accept any casing and stray whitespace. */
  private identifierWhere(identifier: string) {
    const raw = identifier.trim();
    const lower = raw.toLowerCase();
    return {
      OR: [
        { email: lower },
        { email: raw },
        { username: lower },
        { phone: raw },
      ],
    };
  }

  async sendPasswordReset(identifier: string) {
    const user = await this.prisma.user.findFirst({
      where: this.identifierWhere(identifier),
    });
    if (!user) return; // Don't reveal user existence

    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await this.prisma.otpVerification.create({
      data: { userId: user.id, type: OtpType.PASSWORD_RESET, code, expiresAt },
    });

    if (user.email) {
      try {
        await this.emailService.sendPasswordResetEmail(user.email, code);
        this.logger.log(`Password reset email accepted for ${user.email}`);
      } catch (error) {
        this.logger.error(
          `Password reset email to ${user.email} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        throw new BadRequestException(
          'We could not send the reset email. Please try again in a minute.',
        );
      }
    } else if (user.phone) {
      await this.smsService.sendOtp(user.phone, code);
    }
  }

  async resetPassword(identifier: string, code: string, newPassword: string) {
    const user = await this.prisma.user.findFirst({
      where: this.identifierWhere(identifier),
    });
    if (!user) throw new BadRequestException('User not found.');

    const otp = await this.prisma.otpVerification.findFirst({
      where: { userId: user.id, type: OtpType.PASSWORD_RESET, code, verified: false, expiresAt: { gt: new Date() } },
    });
    if (!otp) throw new BadRequestException('Invalid or expired reset code.');

    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });

    await Promise.all([
      this.prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
      this.prisma.otpVerification.update({ where: { id: otp.id }, data: { verified: true } }),
      this.prisma.userSession.deleteMany({ where: { userId: user.id } }), // Invalidate all sessions
    ]);
  }

  // ── 2FA ──────────────────────────────────────────────────────────────────
  async setup2FA(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const totp = new OTPAuth.TOTP({
      issuer: this.config.get('TOTP_ISSUER', 'Nexus'),
      label: user.email || user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: new OTPAuth.Secret({ size: 20 }),
    });

    await this.prisma.user.update({ where: { id: userId }, data: { twoFaSecret: totp.secret.base32 } });

    const qrCodeUrl = await QRCode.toDataURL(totp.toString());
    return { secret: totp.secret.base32, qrCode: qrCodeUrl };
  }

  async enable2FA(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user.twoFaSecret) throw new BadRequestException('2FA not set up. Call /auth/2fa/setup first.');

    const totp = new OTPAuth.TOTP({ secret: user.twoFaSecret, digits: 6, period: 30 });
    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) throw new BadRequestException('Invalid 2FA code.');

    await this.prisma.user.update({ where: { id: userId }, data: { twoFaEnabled: true } });
  }

  async verify2FA(
    challengeToken: string,
    code: string,
    deviceInfo: { ip: string; userAgent: string },
  ) {
    let payload: { sub?: string; type?: string };
    try {
      payload = this.jwt.verify(challengeToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired 2FA challenge.');
    }

    if (payload.type !== '2fa' || !payload.sub) {
      throw new UnauthorizedException('Invalid 2FA challenge.');
    }

    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.isSuspended) {
      throw new UnauthorizedException('Invalid 2FA challenge.');
    }
    if (!user.twoFaEnabled || !user.twoFaSecret) {
      throw new BadRequestException('2FA is not enabled for this account.');
    }

    const totp = new OTPAuth.TOTP({ secret: user.twoFaSecret, digits: 6, period: 30 });
    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) throw new UnauthorizedException('Invalid 2FA code.');

    const tokens = await this.generateTokens(user.id, deviceInfo);
    return { user: this.sanitizeUser(user), ...tokens };
  }

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Account not found.');
    if (!user.passwordHash) {
      throw new BadRequestException(
        'This account has no password. Use "Forgot password" to set one.',
      );
    }

    const valid = await argon2.verify(user.passwordHash, currentPassword);
    if (!valid) throw new UnauthorizedException('Current password is incorrect.');
    if (currentPassword === newPassword) {
      throw new BadRequestException('New password must be different from the current one.');
    }

    const passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });

    // Changing the password revokes every device, including this one.
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
      this.prisma.userSession.deleteMany({ where: { userId } }),
    ]);

    return { message: 'Password changed. Sign in again on every device.' };
  }

  async disable2FA(userId: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.twoFaEnabled || !user.twoFaSecret) {
      throw new BadRequestException('Two-factor authentication is not enabled.');
    }

    const totp = new OTPAuth.TOTP({ secret: user.twoFaSecret, digits: 6, period: 30 });
    if (totp.validate({ token: code, window: 1 }) === null) {
      throw new BadRequestException('Invalid 2FA code.');
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFaEnabled: false, twoFaSecret: null },
    });

    return { message: 'Two-factor authentication disabled.' };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────
  private calculateAge(dob: Date): number {
    const today = new Date();
    let age = today.getFullYear() - dob.getFullYear();
    const m = today.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
    return age;
  }

  private async generateUniqueUsername(base: string): Promise<string> {
    const username = base.substring(0, 25);
    let attempt = 0;
    while (true) {
      const candidate = attempt === 0 ? username : `${username}_${attempt}`;
      const exists = await this.prisma.user.findUnique({ where: { username: candidate } });
      if (!exists) return candidate;
      attempt++;
    }
  }

  private sanitizeUser(user: any) {
    const { passwordHash, twoFaSecret, ...safe } = user;
    return safe;
  }

  private detectDeviceType(ua: string): string {
    if (/mobile/i.test(ua)) return 'mobile';
    if (/tablet|ipad/i.test(ua)) return 'tablet';
    return 'desktop';
  }

  private detectDeviceName(ua: string): string {
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android Device';
    if (/Windows/.test(ua)) return 'Windows PC';
    if (/Mac/.test(ua)) return 'Mac';
    return 'Unknown Device';
  }

  async validateUser(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId } });
  }
}
