import { NextRequest, NextResponse } from 'next/server';
import { protectedRoute } from '@/lib/accounts';
import { readSocialInbox } from '@/lib/social-messaging';
import { socialFailure } from '@/lib/social-http';
import { currentAccount } from '@/lib/tenant-context';
import { readTenantAISettings } from '@/lib/ai/tenant-settings-server';
import { socialQuickReply } from '@/lib/ai/social-replies';
import type { SocialChannel } from '@/lib/social-model';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const GET=protectedRoute(async(request:NextRequest)=>{
 try {
   const q=request.nextUrl.searchParams;
   const data=await readSocialInbox({channel:q.get('channel') as SocialChannel,threadId:q.get('threadId'),before:q.get('before'),contactsBefore:q.get('contactsBefore')});
   // Keep Messenger's temporary media links server-side, including on older pages.
   for (const contact of data.contacts) {
     if (contact.channel !== 'facebook') continue;
     for (const message of contact.messages) {
       if (message.direction === 'incoming' && message.mediaType === 'audio') message.mediaUrls = [];
     }
   }
   if (!q.get('before') && data.contacts.some(c => c.mode !== 'human')) {
     // Keep manual replies available even when the settings service is temporarily down.
     const settings = await readTenantAISettings(currentAccount()!.companyId).catch(() => null);
     for (const contact of data.contacts) {
       if (!settings) { contact.aiSettingsUnavailable = true; continue; }
       contact.automaticEnabled = settings.automaticMode === 'qualify';
       contact.assistantEnabled = settings.brokerAssistantEnabled;
       contact.replySuggestion = socialQuickReply(contact, settings);
     }
   }
   return NextResponse.json({data}, {headers:{'Cache-Control':'private, no-store'}});
 }
 catch(error){return socialFailure(error);}
});
