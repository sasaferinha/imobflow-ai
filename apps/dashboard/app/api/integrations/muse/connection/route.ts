import { NextRequest, NextResponse } from 'next/server';
import { ACCOUNT_COOKIE, protectedRoute } from '@/lib/accounts';
import { allowMuseManagement, manageMuseConnection, museEnabled, type MuseAction } from '@/lib/muse/access';
import { hasSafeRequestSize, hasSameOrigin } from '@/lib/request-security';
import { currentAccount } from '@/lib/tenant-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_BYTES = 1024;

function parseAction(raw: string): MuseAction | null {
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return null; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  const keys = Object.keys(body);
  if (body.action === 'revoke' && keys.length === 1) return { action: 'revoke' };
  if (body.action === 'issue' && (body.scope === 'read' || body.scope === 'agenda')) {
    if (keys.length === 2) return { action: 'issue', scope: body.scope };
    if (keys.length === 3 && body.catalog === true) return { action: 'issue', scope: body.scope, catalog: true };
  }
  return null;
}

async function manage(request: NextRequest, input: MuseAction) {
  const account = currentAccount()!;
  if (!museEnabled(account.companyId) && input.action !== 'revoke') {
    if (input.action === 'status') return NextResponse.json({ enabled: false, connection: null });
    return NextResponse.json({ error: 'O Muse ainda não está disponível para esta imobiliária.' }, { status: 403 });
  }
  if (!await allowMuseManagement(account, input.action)) {
    const retry = input.action === 'issue' ? '900' : '60';
    return NextResponse.json({ error: 'Muitas tentativas. Aguarde para tentar novamente.' },
      { status: 429, headers: { 'Retry-After': retry } });
  }
  const session = request.cookies.get(ACCOUNT_COOKIE)!.value;
  return NextResponse.json(await manageMuseConnection(account, session, input));
}

// protectedRoute verifies the panel session, sets the actor and adds private, no-store to every response.
export const GET = protectedRoute(async (request: NextRequest) => manage(request, { action: 'status' }));

export const POST = protectedRoute(async (request: NextRequest) => {
  if (!request.headers.get('origin') || !hasSameOrigin(request)) {
    return NextResponse.json({ error: 'Origem não permitida.' }, { status: 403 });
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return NextResponse.json({ error: 'Envie a solicitação em JSON.' }, { status: 415 });
  }
  if (!hasSafeRequestSize(request, MAX_BYTES)) {
    return NextResponse.json({ error: 'Solicitação muito grande.' }, { status: 413 });
  }
  const raw = await request.text();
  if (Buffer.byteLength(raw) > MAX_BYTES) return NextResponse.json({ error: 'Solicitação muito grande.' }, { status: 413 });
  const input = parseAction(raw);
  if (!input) return NextResponse.json({ error: 'Confira a ação e a permissão selecionada.' }, { status: 400 });
  return manage(request, input);
});
