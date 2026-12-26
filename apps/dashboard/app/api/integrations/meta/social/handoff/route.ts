import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { handoffSocialThread } from '@/lib/social-messaging';
import { socialBody,socialFailure } from '@/lib/social-http';
import { SocialError,type SocialMode } from '@/lib/social-model';
import { currentAccount } from '@/lib/tenant-context';
import { readTenantAISettings } from '@/lib/ai/tenant-settings-server';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const POST=protectedRoute(async(request:NextRequest)=>{
 try {
   const b=await socialBody(request,['threadId','mode']);
   if(typeof b.threadId!=='string'||typeof b.mode!=='string')throw new SocialError('Atendimento inválido.',400);
   if (b.mode === 'automatic' || b.mode === 'suggestions') {
     const settings = await readTenantAISettings(currentAccount()!.companyId);
     if (b.mode === 'automatic' && settings.automaticMode !== 'qualify') {
       throw new SocialError('A imobiliária desativou o atendimento automático. Confira as configurações de IA ou escolha Corretor.',409);
     }
     if (b.mode === 'suggestions' && !settings.brokerAssistantEnabled) {
       throw new SocialError('As sugestões ao corretor estão desativadas nas configurações de IA da imobiliária.',409);
     }
   }
   await handoffSocialThread(b.threadId,b.mode as SocialMode);
   return NextResponse.json({ok:true});
 } catch(error){return socialFailure(error);}
});
