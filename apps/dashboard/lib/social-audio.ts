import { supabaseServiceRequest as db } from './supabase';
import { socialUuid } from './social-model';
import { readSocialClip, storedSocialAudio } from './social-audio-media';
import { transcribeAudio } from './ai/audio-transcription';

/** Only media persisted from a verified Meta webhook is eligible, never a caller-supplied URL. */
export async function transcribeSocialAudio(companyId: string, threadId: string, messageId: string, deadline = Date.now()+20000): Promise<string | null> {
  if (![companyId,threadId,messageId].every(socialUuid) || !process.env.OPENAI_API_KEY || deadline-Date.now()<3000) return null;
  try {
    const timeout = () => Math.max(1, Math.min(3000, deadline-Date.now()));
    const scope = `company_id=eq.${companyId}&thread_id=eq.${threadId}&id=eq.${messageId}`;
    const message = await storedSocialAudio(companyId,threadId,messageId,deadline);
    if (!message) return null;
    if (message.transcript_text) return message.transcript_text;
    const media = await readSocialClip(companyId,threadId,message,deadline);
    if (!media || deadline-Date.now()<1500) return null;
    const text = await transcribeAudio(media.bytes,media.contentType,deadline-Date.now());
    if (!text) return null;
    const saved = await db<Array<{ transcript_text: string }>>(`social_messages?${scope}&transcript_text=is.null&select=transcript_text`, { method: 'PATCH', body: { transcript_text: text }, prefer: 'return=representation', timeoutMs: timeout() });
    if (saved.length === 1 && saved[0].transcript_text === text) return text;
    // A simultaneous analysis may have persisted a different transcription.
    // Use only the stored text so citations and later reviews remain consistent.
    if (deadline-Date.now()<250) return null;
    const [canonical] = await db<Array<{ transcript_text: string | null }>>(`social_messages?${scope}&select=transcript_text&limit=1`, { timeoutMs: timeout() });
    return canonical?.transcript_text || null;
  } catch { return null; }
}
