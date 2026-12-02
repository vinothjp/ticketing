import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The refresh token a sign-in returned, sent back by the mobile app to renew its session. */
export class RefreshTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  refreshToken: string;
}
