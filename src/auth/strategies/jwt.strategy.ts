import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { UnauthorizedException } from '@nestjs/common';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(config: ConfigService, private prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get('JWT_SECRET'),
    });
  }

  async validate(payload: { sub: string; type: string }) {
    if (payload.type !== 'access') throw new UnauthorizedException();
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true, username: true, displayName: true, email: true, phone: true,
        avatarUrl: true, coverUrl: true, bio: true, country: true, website: true,
        profileMode: true, isVerified: true, isVip: true, isSuspended: true,
        isAdmin: true, isCreator: true, emailVerified: true, phoneVerified: true,
        twoFaEnabled: true, language: true, theme: true, followerCount: true,
        followingCount: true, friendCount: true, postCount: true, totalViews: true,
        createdAt: true,
      },
    });
    if (!user || user.isSuspended) throw new UnauthorizedException();
    return user;
  }
}
