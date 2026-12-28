import type { NextRequest } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { currentAccount } from '@/lib/tenant-context';
import { readSocialInbox } from '@/lib/social-messaging';
import { socialUuid } from '@/lib/social-model';
import { readSocialClip, storedSocialAudio } from '@/lib/social-audio-media';
import { privateMediaResponse } from '@/lib/private-media-response';
import { consumeRateLimit, hasSameOrigin } from '@/lib/request-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const unavailable = (status = 404) => new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } });

// Listening is read-only. Analysis and transcription always use a separate action.
export const GET = protectedRoute(async (request: NextRequest) => {
  const actor = currentAccount();
  const params = request.nextUrl.searchParams;
  // Earlier Messenger players only provided the conversation and message.
  const channel = params.get('channel') ?? 'facebook';
  const threadId = params.get('threadId'), messageId = params.get('messageId');
  if (!actor || !hasSameOrigin(request) || request.headers.get('sec-fetch-site') === 'cross-site') return unavailable(403);
  if ((channel !== 'facebook' && channel !== 'instagram') || params.getAll('channel').length > 1 ||
    !socialUuid(threadId) || !socialUuid(messageId) || params.getAll('threadId').length !== 1 ||
    params.getAll('messageId').length !== 1 || [...params.keys()].some(k => !['threadId', 'messageId', 'channel'].includes(k))) return unavailable(400);
  const canRead = async () => {
    const { contacts } = await readSocialInbox({ channel, threadId });
    const contact = contacts.find(row => row.id === threadId && row.channel === channel);
    return contact?.connectionReady === true && (actor.role === 'owner' || contact.assignedBrokerId === actor.brokerId);
  };
  try {
    const bucket = `social-audio:${actor.companyId.replaceAll('-', '')}:${actor.brokerId.replaceAll('-', '')}`;
    if (!await consumeRateLimit(request, bucket, 45, 60)) return unavailable(429);
    if (!await canRead()) return unavailable();
    const deadline = Date.now() + 18000;
    const message = await storedSocialAudio(actor.companyId, threadId, messageId, deadline);
    if (!message) return unavailable();
    const clip = await readSocialClip(actor.companyId, threadId, message, deadline, 'playback', channel);
    // The broker may have lost this assignment while Meta was returning the recording.
    if (!clip || !await canRead()) return unavailable();
    const response = privateMediaResponse(clip, request.headers.get('range'));
    response.headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return response;
  } catch { return unavailable(); }
});
