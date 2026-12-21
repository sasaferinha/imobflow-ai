import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { CrmError } from '@/lib/evolution/model';
import { getEvolutionSnapshot } from '@/lib/evolution/server';
import { allowMuseTool, museEnabled } from '@/lib/muse/access';
import { answerQuestion, teamQuestion, type PanelQuestion } from '@/lib/muse/panel-answers';
import { getPanelPortfolio } from '@/lib/muse/panel-portfolio';
import { hasSafeRequestSize, hasSameOrigin } from '@/lib/request-security';
import { currentAccount } from '@/lib/tenant-context';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const limit = 3072;
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });

function validInput(value: unknown): value is PanelQuestion {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return Object.keys(data).every(k => k === 'question' || k === 'recordId')
    && typeof data.question === 'string' && data.question.trim().length >= 2 && data.question.length <= 400
    && !/[\p{Cc}]|imob_muse_|bearer\s+/iu.test(data.question)
    && (data.recordId === undefined || typeof data.recordId === 'string' && /^[a-z0-9:_-]{1,160}$/i.test(data.recordId));
}

// Use the signed-in panel identity. No connector keys, LLM calls, writes to CRM records or chat storage.
export const POST = protectedRoute(async (request: NextRequest) => {
  const actor = currentAccount()!;
  if (!museEnabled(actor.companyId) || !request.headers.get('origin') || !hasSameOrigin(request))
    return error('Acesso indisponível.', 403);
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return error('Envie uma pergunta em JSON.', 415);
  if (!hasSafeRequestSize(request, limit)) return error('Pergunta muito longa.', 413);
  const raw = await request.text();
  if (Buffer.byteLength(raw) > limit) return error('Pergunta muito longa.', 413);
  let input: unknown;
  try { input = JSON.parse(raw); } catch { return error('Confira a pergunta.', 400); }
  if (!validInput(input)) return error('Escreva uma pergunta de 2 a 400 caracteres, sem chaves de acesso.', 400);
  const team = teamQuestion(input.question);
  if (team && actor.role !== 'owner') return error('O resumo da equipe é exclusivo do administrador.', 403);
  try {
    if (!await allowMuseTool(actor)) return error('Muitas consultas. Aguarde um minuto e tente novamente.', 429);
    const state = team ? (await getEvolutionSnapshot(actor)).state : await getPanelPortfolio(actor);
    return NextResponse.json(answerQuestion(state, actor, input, new Date()));
  } catch (cause) {
    if (cause instanceof CrmError && cause.status === 400) return error(cause.message, 400);
    return error('Não consegui confirmar os dados e suas permissões. Atualize o painel e tente novamente.', 503);
  }
});
