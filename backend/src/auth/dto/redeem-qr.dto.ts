import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The secret a "Sign in on mobile" QR code carries, sent by the mobile app. */
export class RedeemQrDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  token: string;
}
