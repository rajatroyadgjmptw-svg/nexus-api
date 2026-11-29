import { IsString, MinLength, Matches } from 'class-validator';
export class ResetPasswordDto {
  @IsString() identifier: string;
  @IsString() code: string;
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])/, {
    message: 'Password must contain uppercase, lowercase, number and special character.',
  })
  newPassword: string;
}
