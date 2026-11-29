import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateHighlightDto {
  @ApiProperty({ example: 'Berlin' })
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  title!: string;

  @ApiProperty({ type: [String], description: 'Your own story ids.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  storyIds!: string[];

  @ApiPropertyOptional({ example: 'http://localhost:9000/nexus-media/stories/cover.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  coverUrl?: string;
}

export class UpdateHighlightDto {
  @ApiPropertyOptional({ example: 'Berlin' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  title?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  storyIds?: string[];

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  coverUrl?: string | null;
}
