import {
  Controller,
  Get,
  Query,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import axios from 'axios';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

function diagToken(): string {
  const secret = process.env.JWT_SECRET ?? '';
  if (!secret) return '';
  return createHash('sha256').update(`nexus-diag:${secret}`).digest('hex').slice(0, 32);
}

function parseFrom(raw: string | undefined): { name: string; email: string } {
  const value = (raw ?? 'Nexus <noreply@nexus.social>').trim();
  const match = value.match(/^\s*(.*?)\s*<([^>]+)>\s*$/);
  return {
    name: (match?.[1] || 'Nexus').replace(/^"|"$/g, '').trim() || 'Nexus',
    email: (match?.[2] || value).trim(),
  };
}

@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('live')
  @ApiOperation({ summary: 'Liveness check without database access' })
  live() {
    return {
      status: 'ok',
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      version: process.env.npm_package_version ?? '1.0.0',
    };
  }

  @Get('diagnostics/email')
  @ApiOperation({ summary: 'Temporary Brevo delivery diagnostics (token protected)' })
  async emailDiagnostics(@Query('token') token?: string, @Query('to') to?: string) {
    const expected = diagToken();
    if (!expected || token !== expected) {
      throw new UnauthorizedException('Invalid diagnostics token.');
    }

    const apiKey = process.env.BREVO_API_KEY?.trim();
    if (!apiKey) return { configured: false };

    const client = axios.create({
      baseURL: 'https://api.brevo.com/v3',
      headers: { 'api-key': apiKey, accept: 'application/json' },
      timeout: 20000,
    });

    async function read(path: string, params?: Record<string, unknown>) {
      try {
        const response = await client.get(path, { params });
        return { ok: true, data: response.data };
      } catch (error) {
        if (axios.isAxiosError(error)) {
          return {
            ok: false,
            status: error.response?.status ?? null,
            error: error.response?.data ?? error.message,
          };
        }
        return { ok: false, error: String(error) };
      }
    }

    const [account, senders, domains, events, emails] = await Promise.all([
      read('/account'),
      read('/senders'),
      read('/senders/domains'),
      read('/smtp/statistics/events', { days: 3, limit: 100, sort: 'desc' }),
      read('/smtp/emails', { limit: 50, sort: 'desc' }),
    ]);

    const result: Record<string, unknown> = {
      from: parseFrom(process.env.EMAIL_FROM),
      account,
      senders,
      domains,
      events,
      emails,
    };

    if (to && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) {
      const sender = parseFrom(process.env.EMAIL_FROM);
      try {
        const response = await client.post('/smtp/email', {
          sender,
          to: [{ email: to }],
          subject: 'Nexus email test',
          htmlContent:
            '<p>This is a test from the Nexus API diagnostics endpoint. If you can read this, Brevo delivery is working.</p>',
        });
        result.test = { ok: true, messageId: response.data?.messageId ?? null, to };
      } catch (error) {
        result.test = axios.isAxiosError(error)
          ? { ok: false, status: error.response?.status ?? null, error: error.response?.data ?? error.message }
          : { ok: false, error: String(error) };
      }
    }

    return result;
  }

  @Get()
  @ApiOperation({ summary: 'Liveness and database readiness check' })
  async check() {
    const startedAt = Date.now();

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException({
        status: 'error',
        database: 'down',
        timestamp: new Date().toISOString(),
      });
    }

    return {
      status: 'ok',
      database: 'up',
      uptime: Math.round(process.uptime()),
      latencyMs: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
      version: process.env.npm_package_version ?? '1.0.0',
    };
  }
}
