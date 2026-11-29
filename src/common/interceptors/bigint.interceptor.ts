import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

/**
 * Prisma returns BigInt and Decimal values that JSON.stringify cannot handle.
 * This interceptor recursively converts them into JSON-safe primitives.
 */
function toJsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString();
  }

  if (value === null || value === undefined) return value;

  if (value instanceof Date) return value.toISOString();

  if (Buffer.isBuffer(value)) return value;

  if (Array.isArray(value)) return value.map(toJsonSafe);

  if (typeof value === 'object') {
    // Prisma Decimal and similar types expose a reliable toJSON.
    const maybeJson = value as { toJSON?: () => unknown };
    if (typeof maybeJson.toJSON === 'function') return maybeJson.toJSON();

    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      output[key] = toJsonSafe(nested);
    }
    return output;
  }

  return value;
}

@Injectable()
export class BigIntInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(map(toJsonSafe));
  }
}
