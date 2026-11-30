import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export const MESSAGE_TYPES = [
  'TEXT',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'FILE',
  'VOICE',
] as const;

export type SendableMessageType = (typeof MESSAGE_TYPES)[number];

export const REACTION_EMOJIS = [
  '❤️',
  '😂',
  '😮',
  '😢',
  '😡',
  '👍',
  '🔥',
  '👏',
] as const;

export class CreateConversationDto {
  @ApiProperty({ description: 'Id of the person to message.' })
  @IsUUID()
  userId!: string;
}

export class ConversationListQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'unread', 'archived'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'unread', 'archived'])
  filter?: 'all' | 'unread' | 'archived';

  @ApiPropertyOptional({ description: 'Search by name, username or message text.' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;
}

export class ConversationMessagesQueryDto {
  @ApiPropertyOptional({
    description: 'ISO timestamp; return messages newer than this.',
  })
  @IsOptional()
  @IsISO8601()
  after?: string;

  @ApiPropertyOptional({
    description: 'Id of the last message seen; returns messages newer than it.',
  })
  @IsOptional()
  @IsUUID()
  afterId?: string;

  @ApiPropertyOptional({
    description: 'ISO timestamp; return messages older than this.',
  })
  @IsOptional()
  @IsISO8601()
  before?: string;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SendDirectMessageDto {
  @ApiPropertyOptional({ example: 'Hey! Are you free for a shoot on Saturday?' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  content?: string;

  @ApiPropertyOptional({ enum: MESSAGE_TYPES, default: 'TEXT' })
  @IsOptional()
  @IsIn(MESSAGE_TYPES)
  type?: SendableMessageType;

  @ApiPropertyOptional({ description: 'Public HTTPS attachment URL.' })
  @IsOptional()
  @IsUrl({ require_protocol: true, protocols: ['https'] })
  @MaxLength(2048)
  mediaUrl?: string;

  @ApiPropertyOptional({ example: 'image/jpeg' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  mediaType?: string;

  @ApiPropertyOptional({ example: 'holiday.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;

  @ApiPropertyOptional({ description: 'Attachment size in bytes.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1_000_000_000)
  fileSize?: number;

  @ApiPropertyOptional({ description: 'Voice or video duration in seconds.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(86_400)
  durationSeconds?: number;

  @ApiPropertyOptional({ description: 'Message being replied to.' })
  @IsOptional()
  @IsUUID()
  replyToId?: string;

  @ApiPropertyOptional({
    description:
      'Client idempotency key. Retrying with the same key never creates a duplicate.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(64)
  clientKey?: string;
}

export class EditDirectMessageDto {
  @ApiProperty({ example: 'Edited message' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}

export class MessageReactionDto {
  @ApiProperty({ enum: REACTION_EMOJIS })
  @IsIn(REACTION_EMOJIS)
  emoji!: (typeof REACTION_EMOJIS)[number];
}

export class TypingDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  typing!: boolean;
}

export class ConversationSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isMuted?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isArchived?: boolean;
}
