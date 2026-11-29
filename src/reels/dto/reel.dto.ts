import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorQueryDto } from '../../posts/dto/cursor-query.dto';

export const REEL_MAX_SECONDS = 180;
export const REEL_MAX_SEGMENTS = 6;
export const REEL_MAX_OVERLAYS = 8;

export class ReelSegmentDto {
  @ApiProperty({ example: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(REEL_MAX_SECONDS)
  start!: number;

  @ApiProperty({ example: 12.4 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(REEL_MAX_SECONDS)
  end!: number;
}

export class ReelOverlayDto {
  @ApiProperty({ example: 'Golden hour' })
  @IsString()
  @MaxLength(120)
  text!: string;

  @ApiPropertyOptional({ example: 0.5, description: 'Normalised horizontal centre (0–1).' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  x?: number;

  @ApiPropertyOptional({ example: 0.2, description: 'Normalised vertical centre (0–1).' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  y?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(REEL_MAX_SECONDS)
  start?: number;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(REEL_MAX_SECONDS)
  end?: number;

  @ApiPropertyOptional({ example: 48 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(12)
  @Max(160)
  size?: number;

  @ApiPropertyOptional({ example: '#ffffff' })
  @IsOptional()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  color?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  background?: boolean;

  @ApiPropertyOptional({ enum: ['sans', 'serif', 'mono'] })
  @IsOptional()
  @IsIn(['sans', 'serif', 'mono'])
  font?: 'sans' | 'serif' | 'mono';
}

export class ReelEditDto {
  @ApiPropertyOptional({ type: [ReelSegmentDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(REEL_MAX_SEGMENTS)
  @ValidateNested({ each: true })
  @Type(() => ReelSegmentDto)
  segments?: ReelSegmentDto[];

  @ApiPropertyOptional({ example: 1.25, minimum: 0.5, maximum: 2, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(2)
  speed?: number;

  @ApiPropertyOptional({ enum: ['none', 'warm', 'cool', 'mono', 'vivid', 'fade'], default: 'none' })
  @IsOptional()
  @IsIn(['none', 'warm', 'cool', 'mono', 'vivid', 'fade'])
  filter?: 'none' | 'warm' | 'cool' | 'mono' | 'vivid' | 'fade';

  @ApiPropertyOptional({ enum: ['cover', 'contain'], default: 'cover' })
  @IsOptional()
  @IsIn(['cover', 'contain'])
  crop?: 'cover' | 'contain';

  @ApiPropertyOptional({ type: [ReelOverlayDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REEL_MAX_OVERLAYS)
  @ValidateNested({ each: true })
  @Type(() => ReelOverlayDto)
  overlays?: ReelOverlayDto[];

  @ApiPropertyOptional({ example: 1.2 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(REEL_MAX_SECONDS)
  coverTime?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  keepOriginalAudio?: boolean;

  @ApiPropertyOptional({ example: 0.3 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  musicVolume?: number;

  @ApiPropertyOptional({ example: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(REEL_MAX_SECONDS)
  voiceoverStart?: number;
}

export class CreateReelDto {
  @ApiProperty({ example: 'http://localhost:9000/nexus-media/reels-source/abc.mp4' })
  @IsString()
  @MaxLength(2048)
  sourceUrl!: string;

  @ApiProperty({ example: 14.2 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(REEL_MAX_SECONDS)
  durationSeconds!: number;

  @ApiPropertyOptional({ example: 1080 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  width?: number;

  @ApiPropertyOptional({ example: 1920 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  height?: number;

  @ApiPropertyOptional({ example: 'A quiet morning in Berlin.' })
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  caption?: string;

  @ApiPropertyOptional({ enum: ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'] })
  @IsOptional()
  @IsIn(['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'])
  visibility?: 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'PRIVATE';

  @ApiPropertyOptional({ example: 'Berlin, Germany' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isDraft?: boolean;

  @ApiPropertyOptional({ description: 'Licensed MusicTrack id.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  musicId?: string | null;

  @ApiPropertyOptional({ description: 'Nexus CDN URL for a recorded voiceover.' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  voiceoverUrl?: string | null;

  @ApiPropertyOptional({ description: 'Reel being remixed.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  remixOfId?: string;

  @ApiPropertyOptional({ type: ReelEditDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReelEditDto)
  edit?: ReelEditDto;
}

export class UpdateReelDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  sourceUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.5)
  @Max(REEL_MAX_SECONDS)
  durationSeconds?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  caption?: string;

  @ApiPropertyOptional({ enum: ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'] })
  @IsOptional()
  @IsIn(['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'])
  visibility?: 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'PRIVATE';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  musicId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  voiceoverUrl?: string | null;

  @ApiPropertyOptional({ type: ReelEditDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReelEditDto)
  edit?: ReelEditDto;
}

export class RecordReelViewDto {
  @ApiProperty({ example: 8400 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3_600_000)
  watchMs!: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  completed?: boolean;
}

export class ReelFeedQueryDto extends CursorQueryDto {
  @ApiPropertyOptional({ enum: ['for-you', 'following'], default: 'for-you' })
  @IsOptional()
  @IsIn(['for-you', 'following'])
  scope?: 'for-you' | 'following' = 'for-you';
}

export class ReelMineQueryDto {
  @ApiPropertyOptional({ enum: ['draft', 'processing', 'ready', 'failed'], default: 'draft' })
  @IsOptional()
  @IsIn(['draft', 'processing', 'ready', 'failed'])
  status?: 'draft' | 'processing' | 'ready' | 'failed' = 'draft';
}
