import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-local';
import { AuthService } from '../auth.service';

@Injectable()
export class LocalStrategy extends PassportStrategy(Strategy, 'local') {
  constructor(private authService: AuthService) {
    super({ usernameField: 'identifier' });
  }
  async validate(identifier: string, password: string) {
    return this.authService.login({ identifier, password }, { ip: '', userAgent: '' });
  }
}
