import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DeleteAccountDto {
  @ApiProperty({ example: 'DELETE', description: 'Must be the literal string DELETE' })
  @IsIn(['DELETE'], { message: 'Type DELETE to confirm account deletion.' })
  confirm: string;

  @ApiPropertyOptional({ description: 'Required for accounts that have a password' })
  @IsOptional()
  @IsString()
  password?: string;
}
