import { protectedRoute } from '@/lib/accounts';
import { mediaResponse } from '@/lib/media-studio/http';
import { mediaStudioProperties } from '@/lib/media-studio/server';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = protectedRoute(async () => mediaResponse(async () => ({ properties: await mediaStudioProperties() })));
