import { IsBoolean, IsEnum, IsIn, IsOptional, Matches } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { ProfileMode } from '@prisma/client';

export class UpdateSettingsDto {
  @ApiPropertyOptional({ enum: ProfileMode })
  @IsOptional()
  @IsEnum(ProfileMode)
  profileMode?: ProfileMode;

  @ApiPropertyOptional({ example: 'en' })
  @IsOptional()
  @Matches(/^[a-z]{2}(-[A-Z]{2})?$/, { message: 'Language must be a valid locale, e.g. en or pt-BR.' })
  language?: string;

  @ApiPropertyOptional({ example: 'dark', enum: ['dark', 'light', 'system'] })
  @IsOptional()
  @IsIn(['dark', 'light', 'system'])
  theme?: string;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  showActivityStatus?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  allowFriendRequests?: boolean;

  @ApiPropertyOptional({ example: 'followers', enum: ['everyone', 'followers', 'friends', 'nobody'] })
  @IsOptional()
  @IsIn(['everyone', 'followers', 'friends', 'nobody'])
  allowMessagesFrom?: string;
}
