import {
  Controller,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { APIError } from 'better-auth/api';
import { fromNodeHeaders } from 'better-auth/node';
import { and, eq } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { auth } from '../auth/auth';
import { db, schema } from '../db/client';
import { findInvitationByToken } from './tokens';

const passApiError = (err: unknown) => {
  if (err instanceof APIError)
    throw new HttpException(
      { code: err.body?.code, message: err.body?.message },
      err.statusCode,
    );
  throw err;
};

// The accept page talks to these, using the token from the emailed link.
// Better Auth still enforces that the signed-in email matches the invite.
@Controller('api/invites')
export class InvitesController {
  // Public: shows "Saif invited you to X" before sign-in. The token is the secret.
  @Get(':token')
  async show(@Param('token') token: string, @Req() req: Request) {
    const invite = await this.load(token);
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    const [account] = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, invite.email));
    let state: string =
      invite.status === 'accepted'
        ? 'accepted'
        : invite.status === 'rejected'
          ? 'declined'
          : invite.status === 'canceled'
            ? 'revoked'
            : invite.expiresAt < new Date()
              ? 'expired'
              : 'pending';
    // Already in the workspace (accepted here, or added some other way).
    if (session) {
      const [m] = await db
        .select({ id: schema.member.id })
        .from(schema.member)
        .where(
          and(
            eq(schema.member.organizationId, invite.organizationId),
            eq(schema.member.userId, session.user.id),
          ),
        );
      if (m) state = 'member';
    }
    return {
      state,
      email: invite.email,
      role: invite.role ?? 'member',
      organizationId: invite.organizationId,
      organizationName: invite.organizationName,
      inviterName: invite.inviterName || invite.inviterEmail,
      hasAccount: !!account,
    };
  }

  // New people only: the link was emailed to this address, so it proves the inbox just
  // like a sign-in code would. Creates the account (email verified) and signs them in.
  @Post(':token/sign-up')
  @HttpCode(200)
  async signUp(
    @Param('token') token: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const invite = await this.load(token);
    if (invite.status !== 'pending' || invite.expiresAt < new Date())
      throw new HttpException(
        {
          code: 'INVITATION_NOT_PENDING',
          message: 'This invite is no longer valid.',
        },
        400,
      );
    const [existing] = await db
      .select({ id: schema.user.id })
      .from(schema.user)
      .where(eq(schema.user.email, invite.email));
    if (existing)
      throw new HttpException(
        {
          code: 'ACCOUNT_EXISTS',
          message: 'You already have an account. Sign in instead.',
        },
        400,
      );
    try {
      const otp = await auth.api.createVerificationOTP({
        body: { email: invite.email, type: 'sign-in' },
      });
      const { headers } = await auth.api.signInEmailOTP({
        body: { email: invite.email, otp },
        returnHeaders: true,
      });
      const cookies = headers.getSetCookie();
      if (cookies.length) res.setHeader('set-cookie', cookies);
      return { ok: true };
    } catch (err) {
      passApiError(err);
    }
  }

  @Post(':token/accept')
  @HttpCode(200)
  accept(@Param('token') token: string, @Req() req: Request) {
    return this.respond(token, req, async (invitationId, headers) => {
      const result = await auth.api.acceptInvitation({
        body: { invitationId },
        headers,
      });
      return { organizationId: result?.member.organizationId };
    });
  }

  @Post(':token/decline')
  @HttpCode(200)
  decline(@Param('token') token: string, @Req() req: Request) {
    return this.respond(token, req, async (invitationId, headers) => {
      await auth.api.rejectInvitation({ body: { invitationId }, headers });
      return { ok: true };
    });
  }

  private async load(token: string) {
    const id = await findInvitationByToken(token);
    if (!id) throw new NotFoundException({ state: 'invalid' });
    const [row] = await db
      .select({
        id: schema.invitation.id,
        email: schema.invitation.email,
        role: schema.invitation.role,
        status: schema.invitation.status,
        expiresAt: schema.invitation.expiresAt,
        organizationId: schema.invitation.organizationId,
        organizationName: schema.organization.name,
        inviterName: schema.user.name,
        inviterEmail: schema.user.email,
      })
      .from(schema.invitation)
      .innerJoin(
        schema.organization,
        eq(schema.organization.id, schema.invitation.organizationId),
      )
      .innerJoin(schema.user, eq(schema.user.id, schema.invitation.inviterId))
      .where(eq(schema.invitation.id, id));
    if (!row) throw new NotFoundException({ state: 'invalid' });
    return row;
  }

  private async respond<T>(
    token: string,
    req: Request,
    act: (invitationId: string, headers: Headers) => Promise<T>,
  ) {
    const headers = fromNodeHeaders(req.headers);
    const session = await auth.api.getSession({ headers });
    if (!session) throw new UnauthorizedException({ code: 'NOT_SIGNED_IN' });
    const id = await findInvitationByToken(token);
    if (!id) throw new NotFoundException({ code: 'INVITATION_NOT_FOUND' });
    try {
      return await act(id, headers);
    } catch (err) {
      passApiError(err);
    }
  }
}
