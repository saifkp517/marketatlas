import {
  Controller,
  Get,
  HttpCode,
  MessageEvent,
  Post,
  Req,
  Sse,
  UnauthorizedException,
} from '@nestjs/common';
import { fromNodeHeaders } from 'better-auth/node';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { auth } from '../auth/auth';
import { db, schema } from '../db/client';
import { subscribe } from './bus';

async function userIdOf(req: Request) {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  if (!session) throw new UnauthorizedException({ message: 'Sign in first.' });
  return session.user.id;
}

@Controller('api')
export class EventsController {
  // One live stream per signed-in tab: workspace activity and personal notifications.
  @Sse('events')
  async stream(@Req() req: Request): Promise<Observable<MessageEvent>> {
    const userId = await userIdOf(req);
    return new Observable<MessageEvent>((sub) => {
      const off = subscribe(userId, (event) => sub.next({ data: event }));
      // Keeps proxies from closing an idle connection.
      const ping = setInterval(
        () => sub.next({ data: { type: 'ping' } }),
        25_000,
      );
      return () => {
        off();
        clearInterval(ping);
      };
    });
  }

  @Get('notifications')
  async list(@Req() req: Request) {
    const userId = await userIdOf(req);
    return db
      .select()
      .from(schema.notification)
      .where(eq(schema.notification.userId, userId))
      .orderBy(desc(schema.notification.createdAt))
      .limit(30);
  }

  @Post('notifications/read')
  @HttpCode(200)
  async read(@Req() req: Request) {
    const userId = await userIdOf(req);
    await db
      .update(schema.notification)
      .set({ readAt: new Date() })
      .where(
        and(
          eq(schema.notification.userId, userId),
          isNull(schema.notification.readAt),
        ),
      );
    return { ok: true };
  }
}
