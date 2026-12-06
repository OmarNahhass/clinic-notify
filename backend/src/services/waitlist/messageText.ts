import { escapeHtml, toGsm } from '../notification/messages';
import { formatPhone } from '../phone';

// ============================================
// WAITING LIST MESSAGE TEXT (English and French)
// ============================================
// Privacy, as for callback messages: never the service ("Rheumatology" on a lock screen reveals health
// information), never the priority, never the patient's name. Only the clinic, the news, and the private link,
// which shows the rest to the patient alone. Texts stay in GSM-7 (toGsm) to avoid splitting at 70 characters.

export type WaitlistMessageKind = 'joined' | 'new_link' | 'estimate_changed' | 'nearly_next' | 'booked' | 'rebooked' | 'still_needed';
type Lang = 'en' | 'fr';

export interface WaitlistMessageInput {
  kind: WaitlistMessageKind;
  language: Lang;
  clinicName: string;
  clinicPhone: string | null;
  timeZone: string;
  link: string;
  data: { low?: number; high?: number; bookedFor?: string } | null;
}

const range = (lang: Lang, low: number, high: number) => {
  const w = (n: number) => lang === 'fr' ? `${n} semaine${n === 1 ? '' : 's'}` : `${n} week${n === 1 ? '' : 's'}`;
  if (high === 0) return lang === 'fr' ? 'cette semaine' : 'this week';
  if (low === high) return lang === 'fr' ? `environ ${w(high)}` : `about ${w(high)}`;
  if (low === 0) return lang === 'fr' ? `jusqu'à ${w(high)}` : `up to ${w(high)}`;
  return lang === 'fr' ? `de ${low} à ${w(high)}` : `${low} to ${w(high)}`;
};

const when = (lang: Lang, iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(lang === 'fr' ? 'fr-CA' : 'en-CA', { timeZone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    .format(new Date(iso));

// The news itself, one sentence; the same for text and email
const news = (m: WaitlistMessageInput): string => {
  const fr = m.language === 'fr';
  const d = m.data ?? {};
  const phone = m.clinicPhone ? formatPhone(m.clinicPhone) : null;
  switch (m.kind) {
    case 'joined':
      return fr ? 'Vous êtes sur notre liste d\'attente. Voyez votre place et l\'attente estimée en tout temps' : 'You\'re on our waiting list. See your place and estimated wait anytime';
    case 'new_link':
      return fr ? 'Voici votre nouveau lien pour suivre votre place sur notre liste d\'attente' : 'Here is your new link to follow your place on our waiting list';
    case 'estimate_changed':
      return fr ? `Votre attente estimée est maintenant ${range('fr', d.low ?? 0, d.high ?? 0)}. Pourquoi` : `Your estimated wait is now ${range('en', d.low ?? 0, d.high ?? 0)}. Why it changed`;
    case 'nearly_next':
      return fr ? 'Vous êtes presque en tête de notre liste d\'attente. Nous vous contacterons bientôt pour fixer un rendez-vous' : 'You\'re nearly at the top of our waiting list. We\'ll contact you soon to book';
    case 'booked':
    case 'rebooked': {
      const time = when(m.language, d.bookedFor!, m.timeZone);
      const at = time.endsWith('.') ? time.slice(0, -1) : time; // "2:30 p.m." already ends the sentence
      const moved = m.kind === 'rebooked';
      const change = phone ? (fr ? ` Pour le changer : ${phone}.` : ` To change it, call ${phone}.`) : '';
      return fr ? `${moved ? 'Votre rendez-vous a été déplacé au' : 'Votre rendez-vous :'} ${at}.${change} Détails`
        : `${moved ? 'Your appointment moved to' : 'Your appointment is'} ${at}.${change} Details`;
    }
    case 'still_needed':
      return fr ? 'Avez-vous toujours besoin de votre rendez-vous? Dites-le-nous ici' : 'Do you still need your appointment? Please let us know here';
  }
};

export const buildWaitlistSms = (m: WaitlistMessageInput) => {
  const stop = m.language === 'fr' ? 'ARRET pour vous désabonner' : 'Reply STOP to opt out';
  return toGsm(`${m.clinicName}: ${news(m)}: ${m.link} ${stop}`);
};

const SUBJECTS: Record<WaitlistMessageKind, Record<Lang, string>> = {
  joined: { en: 'You\'re on our waiting list', fr: 'Vous êtes sur notre liste d\'attente' },
  new_link: { en: 'Your new waiting list link', fr: 'Votre nouveau lien pour la liste d\'attente' },
  estimate_changed: { en: 'Your estimated wait has changed', fr: 'Votre attente estimée a changé' },
  nearly_next: { en: 'You\'re nearly at the top of the list', fr: 'Vous êtes presque en tête de liste' },
  booked: { en: 'Your appointment', fr: 'Votre rendez-vous' },
  rebooked: { en: 'Your appointment has moved', fr: 'Votre rendez-vous a été déplacé' },
  still_needed: { en: 'Do you still need your appointment?', fr: 'Avez-vous toujours besoin de votre rendez-vous?' },
};

export const buildWaitlistEmail = (m: WaitlistMessageInput) => {
  const fr = m.language === 'fr';
  const sentence = news(m); // emails keep every accent; only texts go through toGsm
  const button = fr ? 'Voir ma place sur la liste' : 'See my place on the list';
  const subject = `${SUBJECTS[m.kind][m.language]} · ${m.clinicName}`;
  const text = [`${fr ? 'Bonjour' : 'Hello'},`, '', `${sentence}:`, m.link, '', `- ${m.clinicName}`].join('\n');
  const html = `<!doctype html>
<html lang="${m.language}">
  <body style="font-family: Arial, sans-serif; color: #222; line-height: 1.5;">
    <p>${fr ? 'Bonjour' : 'Hello'},</p>
    <p>${escapeHtml(sentence)}:</p>
    <p><a href="${escapeHtml(m.link)}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;">${button}</a></p>
    <p style="color:#666;font-size:13px;">${fr ? 'Ce lien est personnel. Ne le partagez pas.' : 'This link is personal. Please don\'t share it.'}</p>
    <p>- ${escapeHtml(m.clinicName)}</p>
  </body>
</html>`;
  return { subject, text, html, fromName: m.clinicName };
};
