import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;
  private readonly logger = new Logger(EmailService.name);
  private readonly configured: boolean;

  constructor(private config: ConfigService) {
    const user = config.get<string>('SMTP_USER');
    const pass = config.get<string>('SMTP_PASS');

    this.configured = Boolean(
      user &&
        pass &&
        pass !== 'change_me' &&
        pass !== 'your_smtp_app_password',
    );

    if (!this.configured) {
      this.logger.warn('SMTP not configured. Verification codes will be logged in development.');
    }

    this.transporter = nodemailer.createTransport({
      host: config.get('SMTP_HOST', 'smtp.gmail.com'),
      port: config.get<number>('SMTP_PORT', 587),
      secure: false,
      auth: { user, pass },
    });
  }

  private async send(to: string, subject: string, html: string) {
    if (!this.configured) {
      const code = html.match(/letter-spacing:12px;[^>]*>(\d{6})</)?.[1] ?? 'unknown';
      this.logger.debug(`[EMAIL DEV] To: ${to} | Subject: ${subject} | Code: ${code}`);
      return;
    }

    await this.transporter.sendMail({
      from: this.config.get('EMAIL_FROM', '"Nexus" <noreply@nexus.social>'),
      to,
      subject,
      html,
    });
  }

  async sendVerificationEmail(to: string, code: string) {
    await this.send(
      to,
      'Verify your Nexus account',
      `
      <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;background:#0A0A0F;color:#fff;padding:40px;border-radius:16px;">
        <div style="text-align:center;margin-bottom:32px;">
          <h1 style="color:#6C63FF;font-size:28px;margin:0;">Nexus</h1>
          <p style="color:#9999BB;margin:8px 0 0;">Connect. Create. Belong.</p>
        </div>
        <h2 style="font-size:20px;margin-bottom:12px;">Verify your email address</h2>
        <p style="color:#9999BB;line-height:1.6;">Use the code below to verify your Nexus account. This code expires in 15 minutes.</p>
        <div style="background:#1A1A26;border:1px solid #2A2A40;border-radius:12px;padding:24px;text-align:center;margin:24px 0;">
          <span style="font-size:36px;letter-spacing:12px;font-weight:700;color:#6C63FF;">${code}</span>
        </div>
        <p style="color:#55556A;font-size:12px;">If you didn't create a Nexus account, you can safely ignore this email.</p>
      </div>
      `,
    );
  }

  async sendPasswordResetEmail(to: string, code: string) {
    await this.send(
      to,
      'Reset your Nexus password',
      `
      <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;background:#0A0A0F;color:#fff;padding:40px;border-radius:16px;">
        <div style="text-align:center;margin-bottom:32px;">
          <h1 style="color:#6C63FF;font-size:28px;margin:0;">Nexus</h1>
        </div>
        <h2 style="font-size:20px;margin-bottom:12px;">Password reset request</h2>
        <p style="color:#9999BB;line-height:1.6;">Use the code below to reset your password. This code expires in 15 minutes.</p>
        <div style="background:#1A1A26;border:1px solid #2A2A40;border-radius:12px;padding:24px;text-align:center;margin:24px 0;">
          <span style="font-size:36px;letter-spacing:12px;font-weight:700;color:#FF6B9D;">${code}</span>
        </div>
        <p style="color:#55556A;font-size:12px;">If you didn't request a password reset, please secure your account immediately.</p>
      </div>
      `,
    );
  }

  async sendWelcomeEmail(to: string, displayName: string) {
    await this.send(
      to,
      'Welcome to Nexus!',
      `
      <div style="font-family:Inter,sans-serif;max-width:480px;margin:0 auto;background:#0A0A0F;color:#fff;padding:40px;border-radius:16px;">
        <div style="text-align:center;margin-bottom:32px;">
          <h1 style="color:#6C63FF;font-size:28px;margin:0;">Nexus</h1>
        </div>
        <h2 style="font-size:20px;">Welcome, ${displayName}!</h2>
        <p style="color:#9999BB;line-height:1.6;">
          Your Nexus account is ready. Connect with people worldwide, share your stories, discover music, and build your creator journey.
        </p>
        <a href="${this.config.get('FRONTEND_URL', 'http://localhost:3000')}/home" 
           style="display:block;background:#6C63FF;color:#fff;text-decoration:none;padding:14px 28px;border-radius:9999px;text-align:center;font-weight:600;margin-top:24px;">
          Get Started →
        </a>
      </div>
      `,
    );
  }
}
