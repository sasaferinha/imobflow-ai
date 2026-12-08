import { cookies } from 'next/headers';
import { ACCOUNT_COOKIE, readAccount } from '@/lib/accounts';
import Studio from './studio';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Melhorar fotos com IA · ImobFlow' };
export default async function PropertyMediaPage() {
  const jar = await cookies();
  const account = await readAccount(jar.get(ACCOUNT_COOKIE)?.value);
  if (!account || account.role !== 'owner') return <main className="crm-access-surface crm-unavailable"><section><h1>Melhorar fotos com IA</h1><p>{account ? 'Esta ferramenta está disponível para o proprietário da empresa.' : 'Entre no painel para escolher os imóveis da sua empresa.'}</p><a href="/painel">Voltar ao painel</a></section></main>;
  return <Studio />;
}
