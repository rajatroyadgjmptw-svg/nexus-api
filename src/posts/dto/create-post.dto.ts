import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class MediaItemDto {
  @ApiProperty({ example: 'http://localhost:9000/nexus-media/posts/abc.jpg' })
  @IsString()
  @MaxLength(2048)
  url!: string;

  @ApiPropertyOptional({ enum: ['image', 'video'] })
  @IsOptional()
  @IsIn(['image', 'video'])
  type?: 'image' | 'video';

  @ApiPropertyOptional({ example: 1080 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  width?: number;

  @ApiPropertyOptional({ example: 1350 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  height?: number;

  @ApiPropertyOptional({ example: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3600)
  durationSeconds?: number;

  @ApiPropertyOptional({ example: 'Sunset over the Spree' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  alt?: string;
}

export class CreatePostDto {
  @ApiPropertyOptional({ enum: ['TEXT', 'PHOTO', 'VIDEO'] })
  @IsOptional()
  @IsIn(['TEXT', 'PHOTO', 'VIDEO'])
  type?: 'TEXT' | 'PHOTO' | 'VIDEO';

  @ApiPropertyOptional({ example: 'Golden hour in Berlin.' })
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  caption?: string;

  @ApiPropertyOptional({ type: [MediaItemDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => MediaItemDto)
  media?: MediaItemDto[];

  @ApiPropertyOptional({ description: 'Attach an audio track by its Nexus music id.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  musicId?: string;

  @ApiPropertyOptional({ example: 'Golden hour' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  audioTitle?: string;

  @ApiPropertyOptional({ example: 'Nova' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  audioArtist?: string;

  @ApiPropertyOptional({ enum: ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'] })
  @IsOptional()
  @IsIn(['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS', 'PRIVATE'])
  visibility?: 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'CLOSE_FRIENDS' | 'PRIVATE';

  @ApiPropertyOptional({ example: 'Berlin, Germany' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;

  @ApiPropertyOptional({ type: [String], example: ['photography', 'berlin'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isDraft?: boolean;

  @ApiPropertyOptional({ example: '2026-12-01T09:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  scheduledAt?: string;

  @ApiPropertyOptional({ description: 'Community the post belongs to (members only).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  groupId?: string;
}
