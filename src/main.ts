import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe, VersioningType } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import * as compression from 'compression';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: ['error', 'warn', 'log', 'debug', 'verbose'],
  });

  const configService = app.get(ConfigService);

  // Render terminates TLS at its proxy; trust one hop so rate limiting uses
  // the real client IP instead of the proxy address.
  app.set('trust proxy', 1);

  // Graceful shutdown: Prisma and sockets close cleanly on SIGTERM.
  app.enableShutdownHooks();

  // ── Security ──────────────────────────────────────
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }));
  app.use(compression());

  // ── CORS ──────────────────────────────────────────
  app.enableCors({
    origin: configService.get('FRONTEND_URL', 'http://localhost:3000'),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-refresh-token'],
  });

  // ── Versioning ────────────────────────────────────
  app.enableVersioning({ type: VersioningType.URI });
  app.setGlobalPrefix(configService.get('API_PREFIX', 'v1'));

  // ── Validation ────────────────────────────────────
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // ── Swagger ───────────────────────────────────────
  if (configService.get('NODE_ENV') !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Nexus API')
      .setDescription('Nexus Social Platform API — Connect. Create. Belong.')
      .setVersion('1.0')
      .addBearerAuth()
      .addTag('auth', 'Authentication & Authorization')
      .addTag('users', 'User Management')
      .addTag('posts', 'Posts, Reels & Stories')
      .addTag('feed', 'Social Feed')
      .addTag('messages', 'Messaging')
      .addTag('music', 'Music Streaming')
      .addTag('groups', 'Groups & Communities')
      .addTag('creator', 'Creator Dashboard')
      .addTag('ads', 'Advertising Platform')
      .addTag('notifications', 'Notifications')
      .addTag('search', 'Search & Discovery')
      .addTag('admin', 'Administration')
      .build();
    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('docs', app, document);
  }

  const port = configService.get<number>('PORT', 3001);
  await app.listen(port);
  console.log(`\n🚀 Nexus API running on: http://localhost:${port}`);
  console.log(`📚 API Docs:            http://localhost:${port}/docs\n`);
}
bootstrap();
