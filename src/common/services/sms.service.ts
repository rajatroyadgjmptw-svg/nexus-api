import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import twilio from 'twilio';

@Injectable()
export class SmsService {
  private client: twilio.Twilio | null = null;
  private readonly logger = new Logger(SmsService.name);

  constructor(private config: ConfigService) {
    const sid = config.get('TWILIO_ACCOUNT_SID');
    const token = config.get('TWILIO_AUTH_TOKEN');
    if (sid && token && sid !== 'your_twilio_account_sid') {
      this.client = twilio(sid, token);
    } else {
      this.logger.warn('Twilio credentials not configured. SMS will log to console in development.');
    }
  }

  async sendOtp(phone: string, code: string) {
    const message = `Your Nexus verification code is: ${code}. Valid for 10 minutes. Do not share this code.`;

    if (this.client) {
      await this.client.messages.create({
        body: message,
        from: this.config.get('TWILIO_PHONE_NUMBER'),
        to: phone,
      });
    } else {
      // Development fallback
      this.logger.debug(`[SMS DEV] To: ${phone} | Message: ${message}`);
    }
  }
}
