import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { fromNodeHeaders } from 'better-auth/node';
import type { Request } from 'express';
import { GuestBusy, GuestLimit, GuestLimited } from '../agent/guest-limit';
import { auth } from '../auth/auth';
import { sendMail } from '../mail/mailer';
import { feedbackEmail } from '../mail/templates';

const MAX_LENGTH = 2000;
// One plain address: it becomes the Reply-To header, so no lists or display names.
const EMAIL = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export class FeedbackBody {
  message!: string;
  /** Where to reply. Only read when signed out; signed-in people use their account's. */
  email?: string;
}

// The bot on the home page: emails what someone asks for to the owner
// (FEEDBACK_TO, else GMAIL_USER). Public, so it's limited per visitor and in total per day.
@ApiTags('feedback')
@Controller('api/feedback')
export class FeedbackController {
  private readonly limit = new GuestLimit({
    perVisitorPerDay: 5,
    allPerDay: 100,
  });

  @Post()
  @HttpCode(200)
  async send(@Req() req: Request, @Body() body: FeedbackBody) {
    const message =
      typeof body?.message === 'string' ? body.message.trim() : '';
    if (!message) throw new BadRequestException('Write a message first.');
    if (message.length > MAX_LENGTH)
      throw new BadRequestException(
        `Keep it under ${MAX_LENGTH.toLocaleString('en-US')} characters.`,
      );

    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    const typed = typeof body.email === 'string' ? body.email.trim() : '';
    if (!session && typed && (typed.length > 254 || !EMAIL.test(typed)))
      throw new BadRequestException("That email address doesn't look right.");
    const email = session?.user.email ?? (typed || null);

    const to = process.env.FEEDBACK_TO || process.env.GMAIL_USER;
    if (!to)
      throw new ServiceUnavailableException(
        "Messages can't be sent right now.",
      );

    const done = this.take(
      session?.user.id ??
        // Behind Vercel the visitor is in x-real-ip (see auth.ts).
        String(req.headers['x-real-ip'] ?? req.socket.remoteAddress),
    );
    try {
      const sent = await sendMail({
        to,
        replyTo: email ?? undefined,
        ...feedbackEmail({
          message,
          email,
          name: session?.user.name || null,
          signedIn: !!session,
        }),
      });
      if (!sent) throw new BadGatewayException("That didn't send. Try again.");
      return { ok: true };
    } finally {
      done();
    }
  }

  private take(visitor: string) {
    try {
      return this.limit.take(visitor);
    } catch (e) {
      if (e instanceof GuestLimited)
        throw new HttpException(
          { message: 'No more messages can be sent today. Try tomorrow.' },
          429,
        );
      if (e instanceof GuestBusy)
        throw new HttpException(
          { message: 'Your last message is still sending.' },
          429,
        );
      throw e;
    }
  }
}
