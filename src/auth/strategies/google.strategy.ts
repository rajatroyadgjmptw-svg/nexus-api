import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, VerifyCallback } from 'passport-google-oauth20';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  constructor(config: ConfigService) {
    // Passport's OAuth2 strategy throws when clientID is empty. Google login is
    // optional, so fall back to inert placeholders when it is not configured.
    super({
      clientID: config.get('GOOGLE_CLIENT_ID') || 'google-oauth-disabled',
      clientSecret: config.get('GOOGLE_CLIENT_SECRET') || 'google-oauth-disabled',
      callbackURL:
        config.get('GOOGLE_CALLBACK_URL') ||
        'http://localhost:3001/v1/auth/google/callback',
      scope: ['email', 'profile'],
    });
  }

  async validate(accessToken: string, refreshToken: string, profile: any, done: VerifyCallback) {
    done(null, profile);
  }
}
