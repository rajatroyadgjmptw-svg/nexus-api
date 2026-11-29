import { IsString, Length } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class TwoFaVerifyDto {
  @ApiProperty({ description: 'Short-lived challenge token returned by /auth/login' })
  @IsString()
  challengeToken: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @Length(6, 6)
  code: string;
}
