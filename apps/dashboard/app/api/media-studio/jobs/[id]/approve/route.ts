import { protectedRoute } from '@/lib/accounts';
import { mediaResponse, requireMediaOrigin } from '@/lib/media-studio/http';
import { jobView, MediaError, readMediaJson } from '@/lib/media-studio/model';
import { approveMediaJob } from '@/lib/media-studio/server';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const POST = protectedRoute(async (request, context: { params: Promise<{ id: string }> }) => mediaResponse(async () => {
  requireMediaOrigin(request);
  const body = await readMediaJson(request, 128);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new MediaError('media_invalid_request');
  return { job: jobView(await approveMediaJob((await context.params).id)) };
}));
