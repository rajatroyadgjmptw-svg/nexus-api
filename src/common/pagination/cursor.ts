import { BadRequestException } from '@nestjs/common';

export interface CursorValue {
  date: Date;
  id: string;
}

/** Opaque keyset cursor: base64url("<ISO date>|<id>"). */
export function encodeCursor(date: Date, id: string): string {
  return Buffer.from(`${date.toISOString()}|${id}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor?: string | null): CursorValue | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const separator = raw.indexOf('|');
    if (separator <= 0) throw new Error('Malformed cursor.');
    const date = new Date(raw.slice(0, separator));
    const id = raw.slice(separator + 1);
    if (Number.isNaN(date.getTime()) || !id) throw new Error('Malformed cursor.');
    return { date, id };
  } catch {
    throw new BadRequestException('Invalid pagination cursor.');
  }
}

/** Opaque offset cursor used by ranked feeds where a keyset is not possible. */
export function encodeOffsetCursor(offset: number): string {
  return Buffer.from(`offset:${Math.max(0, Math.floor(offset))}`, 'utf8').toString('base64url');
}

export function decodeOffsetCursor(cursor?: string | null): number {
  if (!cursor) return 0;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    if (!raw.startsWith('offset:')) throw new Error('Malformed cursor.');
    const offset = Number(raw.slice('offset:'.length));
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000) {
      throw new Error('Malformed cursor.');
    }
    return offset;
  } catch {
    throw new BadRequestException('Invalid pagination cursor.');
  }
}

/** Descending keyset condition on a DateTime field plus id tiebreaker. */
export function beforeCursor(dateField: string, cursor: CursorValue | null) {
  if (!cursor) return undefined;
  return {
    OR: [
      { [dateField]: { lt: cursor.date } },
      { [dateField]: cursor.date, id: { lt: cursor.id } },
    ],
  };
}

/** Ascending keyset condition on a DateTime field plus id tiebreaker. */
export function afterCursor(dateField: string, cursor: CursorValue | null) {
  if (!cursor) return undefined;
  return {
    OR: [
      { [dateField]: { gt: cursor.date } },
      { [dateField]: cursor.date, id: { gt: cursor.id } },
    ],
  };
}
