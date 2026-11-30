import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MediaItemDto } from './create-post.dto';

export class UpdatePostDto {
  @ApiPropertyOptional({ example: 'An updated caption.' })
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

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(30, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ example: '2026-12-01T09:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  scheduledAt?: string;
}
