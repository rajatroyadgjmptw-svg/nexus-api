import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const GROUP_TYPES = ['PUBLIC', 'PRIVATE', 'CREATOR', 'FAN_CLUB'] as const;
export type GroupTypeValue = (typeof GROUP_TYPES)[number];

export class CreateGroupDto {
  @ApiProperty({ example: 'Berlin Street Photography' })
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: GROUP_TYPES, default: 'PUBLIC' })
  @IsOptional()
  @IsIn(GROUP_TYPES)
  type?: GroupTypeValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  rules?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  avatarUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  coverUrl?: string;
}

export class UpdateGroupDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: GROUP_TYPES })
  @IsOptional()
  @IsIn(GROUP_TYPES)
  type?: GroupTypeValue;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  rules?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  avatarUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  coverUrl?: string;
}

export class GroupListQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: GROUP_TYPES })
  @IsOptional()
  @IsIn(GROUP_TYPES)
  type?: GroupTypeValue;

  @ApiPropertyOptional({ enum: ['discover', 'mine', 'managed'], default: 'discover' })
  @IsOptional()
  @IsIn(['discover', 'mine', 'managed'])
  tab?: 'discover' | 'mine' | 'managed';

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class UpdateMemberRoleDto {
  @ApiProperty({ enum: ['ADMIN', 'MODERATOR', 'MEMBER'] })
  @IsIn(['ADMIN', 'MODERATOR', 'MEMBER'])
  role!: 'ADMIN' | 'MODERATOR' | 'MEMBER';
}

export class ResolveJoinRequestDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  action!: 'approve' | 'reject';
}

export class CreateGroupEventDto {
  @ApiProperty({ example: 'Golden hour photo walk' })
  @IsString()
  @MinLength(2)
  @MaxLength(140)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: '2026-12-05T16:00:00.000Z' })
  @IsISO8601()
  startsAt!: string;

  @ApiPropertyOptional({ example: '2026-12-05T18:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isOnline?: boolean;
}

export class RsvpDto {
  @ApiProperty({ enum: ['GOING', 'INTERESTED', 'NOT_GOING'] })
  @IsIn(['GOING', 'INTERESTED', 'NOT_GOING'])
  status!: 'GOING' | 'INTERESTED' | 'NOT_GOING';
}

export class GroupMessagesQueryDto {
  @ApiPropertyOptional({ description: 'ISO timestamp; return messages newer than this.' })
  @IsOptional()
  @IsISO8601()
  after?: string;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SendGroupMessageDto {
  @ApiProperty({ example: 'Meeting at 6 by the river.' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}
