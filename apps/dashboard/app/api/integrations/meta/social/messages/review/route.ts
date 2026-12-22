import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { reviewSocialMessage } from '@/lib/social-messaging';
import { socialBody, socialFailure } from '@/lib/social-http';
import { SocialError } from '@/lib/social-model';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = protectedRoute(async (request: NextRequest) => {
  try {
    const body = await socialBody(request,['threadId','messageId']);
    if (typeof body.threadId !== 'string' || typeof body.messageId !== 'string') throw new SocialError('Mensagem inválida.',400);
    return NextResponse.json({ data: await reviewSocialMessage(body.threadId,body.messageId) }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return socialFailure(error); }
});
