import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CreateConversationDto {
  @ApiProperty({ description: 'Id of the person to message.' })
  @IsUUID()
  userId!: string;
}

export class ConversationMessagesQueryDto {
  @ApiPropertyOptional({
    description: 'ISO timestamp; return messages newer than this.',
  })
  @IsOptional()
  @IsISO8601()
  after?: string;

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
  @ApiProperty({ example: 'Hey! Are you free for a shoot on Saturday?' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}
