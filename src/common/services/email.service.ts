import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import * as nodemailer from 'nodemailer';

type EmailProvider = 'webhook' | 'brevo' | 'smtp' | 'none';

@Injectable()
export class EmailService {
  private transporter: nodemailer.Transporter;
  private readonly logger = new Logger(EmailService.name);
  private readonly provider: EmailProvider;
  private readonly brevoKey?: string;
  private readonly webhookUrl?: string;
  private readonly webhookToken?: string;
  private readonly fromAddress: string;
  private readonly fromName: string;

  constructor(private config: ConfigService) {
    const user = config.get<string>('SMTP_USER');
    const pass = config.get<string>('SMTP_PASS');

    this.brevoKey = config.get<string>('BREVO_API_KEY')?.trim() || undefined;
    this.webhookUrl = config.get<string>('EMAIL_WEBHOOK_URL')?.trim() || undefined;
    this.webhookToken = config.get<string>('EMAIL_WEBHOOK_TOKEN')?.trim() || undefined;

    const from = config.get<string>('EMAIL_FROM', '"Nexus" <noreply@nexus.social>');
    const match = from.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
    this.fromName = (match?.[1] || 'Nexus').replace(/^"|"$/g, '').trim() || 'Nexus';
    this.fromAddress = (match?.[2] || from).trim();

    const smtpConfigured = Boolean(
      user &&
        pass &&
        pass !== 'change_me' &&
        pass !== 'your_smtp_app_password',
    );

    this.provider = this.webhookUrl
      ? 'webhook'
      : this.brevoKey
        ? 'brevo'
        : smtpConfigured
          ? 'smtp'
          : 'none';

    if (this.provider === 'none') {
      this.logger.warn(
        'No email provider configured (set EMAIL_WEBHOOK_URL, BREVO_API_KEY or SMTP_USER/SMTP_PASS). Verification codes will only be logged.',
      );
    } else {
      this.logger.log(`Email provider: ${this.provider} | From: ${this.fromAddress}`);
    }

    this.transporter = nodemailer.createTransport({
      host: config.get('SMTP_HOST', 'smtp.gmail.com'),
      port: config.get<number>('SMTP_PORT', 587),
      secure: false,
      auth: { user, pass },
    });
  }

  get isConfigured(): boolean {
    return this.provider !== 'none';
  }

  private async send(to: string, subject: string, html: string) {
    if (this.provider === 'none') {
      const code = html.match(/letter-spacing:12px;[^>]*>(\d{6})</)?.[1] ?? 'unknown';
      this.logger.debug(`[EMAIL DEV] To: ${to} | Subject: ${subject} | Code: ${code}`);
      return;
    }

    // Render's free tier blocks outbound SMTP ports, so production uses an
    // HTTPS relay (Google Apps Script / Brevo) instead of nodemailer.
    if (this.provider === 'webhook') {
      try {
        const response = await axios.post(
          this.webhookUrl!,
          {
            token: this.webhookToken ?? '',
            to,
            subject,
            html,
            fromName: this.fromName,
            fromAddress: this.fromAddress,
          },
          {
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            timeout: 20000,
            maxRedirects: 5,
          },
        );
        const body =
          typeof response.data === 'string'
            ? response.data
            : JSON.stringify(response.data ?? {});
        if (!body.includes('"ok":true') && !body.includes('"ok": true')) {
          this.logger.error(`Email webhook unexpected response: ${body.slice(0, 500)}`);
          throw new Error('Email delivery failed. Please try again later.');
        }
      } catch (error) {
        const detail = axios.isAxiosError(error)
          ? JSON.stringify(error.response?.data ?? error.message)
          : String(error);
        this.logger.error(`Email webhook send failed: ${detail.slice(0, 500)}`);
        if (error instanceof Error && error.message === 'Email delivery failed. Please try again later.') {
          throw error;
        }
        throw new Error('Email delivery failed. Please try again later.');
      }
      return;
    }

    if (this.provider === 'brevo') {
      try {
        await axios.post(
          'https://api.brevo.com/v3/smtp/email',
          {
            sender: { name: this.fromName, email: this.fromAddress },
            to: [{ email: to }],
            subject,
            htmlContent: html,
          },
          {
            headers: {
              'api-key': this.brevoKey,
              'content-type': 'application/json',
              accept: 'application/json',
            },
            timeout: 15000,
          },
        );
      } catch (error) {
        const detail = axios.isAxiosError(error)
          ? JSON.stringify(error.response?.data ?? error.message)
          : String(error);
        this.logger.error(`Brevo send failed: ${detail.slice(0, 500)}`);
        throw new Error('Email delivery failed. Please try again later.');
      }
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
