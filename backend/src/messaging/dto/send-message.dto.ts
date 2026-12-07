import { IsIn, IsNotEmpty, IsString } from 'class-validator';

export class SendMessageDto {
  // STAFF = the internal chat (client request): Admins and the ticket's
  // consultants only, in-app only — never shown to the client, never emailed.
  @IsIn(['EMAIL', 'INTERNAL', 'STAFF'])
  channel: 'EMAIL' | 'INTERNAL' | 'STAFF';

  @IsString()
  @IsNotEmpty()
  body: string;
}
