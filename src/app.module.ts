import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ScheduleModule } from '@nestjs/schedule';

import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { MediaModule } from './media/media.module';
import { HealthModule } from './health/health.module';
import { PostsModule } from './posts/posts.module';
import { StoriesModule } from './stories/stories.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ReelsModule } from './reels/reels.module';
import { SearchModule } from './search/search.module';
import { ListsModule } from './lists/lists.module';
import { GroupsModule } from './groups/groups.module';
import { MessagesModule } from './messages/messages.module';
import { BigIntInterceptor } from './common/interceptors/bigint.interceptor';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env' }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (cs: ConfigService) => ({
        throttlers: [
          {
            ttl: Number(cs.get('THROTTLE_TTL', 60)) * 1000,
            limit: Number(cs.get('THROTTLE_LIMIT', 100)),
          },
        ],
      }),
    }),
    ScheduleModule.forRoot(),

    // Data
    PrismaModule,

    // Shipped feature modules. New domains are added here as their phase lands.
    AuthModule,
    UsersModule,
    MediaModule,
    PostsModule,
    StoriesModule,
    NotificationsModule,
    ReelsModule,
    SearchModule,
    ListsModule,
    GroupsModule,
    MessagesModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_INTERCEPTOR, useClass: BigIntInterceptor },
  ],
})
export class AppModule {}
