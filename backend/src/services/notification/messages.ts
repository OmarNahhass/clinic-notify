import { CallbackWindow, formatCallbackWindow, Language } from './callbackWindow';
import { formatPhone } from '../phone';

// ============================================
// PATIENT MESSAGE TEXT  (English and French)
// ============================================
// Privacy rules (HIPAA / PHIPA minimum necessary):
//   - Never include the test name: SMS is unencrypted and shows on lock screens, and a name
//     like "HIV Panel" would reveal health information. (There is deliberately no testType input.)
//   - Never include the patient's name, results, or anything clinical
//   - Only: clinic name, when results are expected, when we'll call, and the clinic's phone number
// SMS text sticks to the GSM-7 character set: a single character outside it (an emoji, a curly quote,
// or French letters like ê, ç, î) makes carriers split messages at 70 characters instead of 160.
// toGsm() swaps those for their plain versions (ê -> e); é, è, à and ù are in GSM-7 and stay.
// English fits one 160-character segment with clinic names up to 27 characters with a North American
// phone, 47 without. French is a little longer: 24 and 43.

export type { Language };

export interface MessageInput {
  clinicName: string;
  timeZone: string; // clinic's timezone; all times are shown in it
  resultsReadyAt: Date;
  callbackWindow: CallbackWindow;
  clinicPhone?: string | null; // E.164: the number we call from, and the one to call if the time doesn't work
  replyToEmail?: string | null; // where the patient's reply to the email goes
  language?: Language; // default English
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
  fromName?: string; // shown as the sender ("Maple Clinic") instead of the bare sending address
  replyTo?: string;
}

// French abbreviations end in a period ("mer. 30 sept."); drop it so a sentence ending here doesn't get two
const formatDay = (date: Date, timeZone: string, language: Language) =>
  new Intl.DateTimeFormat(language === 'fr' ? 'fr-CA' : 'en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' })
    .format(date).replace(/\.$/, '');

// Every character GSM-7 can send in one segment
const GSM7 = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
);

// Replace characters that aren't in GSM-7 with the nearest one that is
export const toGsm = (text: string) =>
  Array.from(
    text.replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"').replace(/[\u00a0\u202f]/g, ' ')
  ).map((ch) => {
    if (GSM7.has(ch)) return ch;
    const plain = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // ê -> e, Î -> I, ç -> c
    return Array.from(plain).every((c) => GSM7.has(c)) ? plain : ch;
  }).join('');

export const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ============================================
// SMS
// ============================================

export const buildSmsText = (input: MessageInput): string => {
  const language = input.language ?? 'en';
  const readyDay = formatDay(input.resultsReadyAt, input.timeZone, language);
  const window = formatCallbackWindow(input.callbackWindow, input.timeZone, language);
  const phone = input.clinicPhone ? formatPhone(input.clinicPhone) : null;

  // "from <number>" doubles as caller ID and the number to call back, in the fewest characters
  if (language === 'fr') {
    return toGsm(
      `${input.clinicName} : résultats attendus d'ici le ${readyDay}. ` +
        `Appel prévu le ${window}${phone ? `, du ${phone}` : ''}. ARRET pour vous désabonner`
    );
  }
  return toGsm(
    `${input.clinicName}: Your test results are expected by ${readyDay}. ` +
      `We'll call you ${window}${phone ? ` from ${phone}` : ''}. Reply STOP to opt out`
  );
};

// ============================================
// EMAIL
// ============================================

interface EmailWording {
  subject: string;
  greeting: string;
  ready: (clinic: string, day: string) => string;
  call: (window: string, from: string) => string; // `from` is '' or the (possibly linked) phone
  noNeed: string;
  otherTime: (phone: string | null) => string;
}

const WORDING: Record<Language, (clinic: string) => EmailWording> = {
  en: (clinic) => ({
    subject: `An update from ${clinic} about your test`,
    greeting: 'Hello,',
    ready: (c, day) => `Your test results from ${c} should be ready by ${day}.`,
    call: (window, from) => `A member of our team will call you ${window}${from ? ` from ${from}` : ''} to go over them.`,
    noNeed: 'No need to call us in the meantime.',
    otherTime: (phone) => `If that time does not work for you, ${phone ? `call us at ${phone}` : 'please contact the clinic'}.`,
  }),
  fr: (clinic) => ({
    subject: `Des nouvelles de ${clinic} au sujet de votre examen`,
    greeting: 'Bonjour,',
    ready: (_c, day) => `Les résultats de votre examen devraient être prêts d'ici le ${day}.`,
    call: (window, from) => `Un membre de notre équipe vous appellera le ${window}${from ? `, du ${from},` : ''} pour en discuter.`,
    noNeed: "Inutile de nous appeler d'ici là.",
    otherTime: (phone) => `Si ce moment ne vous convient pas, ${phone ? `appelez-nous au ${phone}` : 'veuillez communiquer avec la clinique'}.`,
  }),
};

export const buildEmail = (input: MessageInput): EmailContent => {
  const language = input.language ?? 'en';
  const readyDay = formatDay(input.resultsReadyAt, input.timeZone, language);
  const window = formatCallbackWindow(input.callbackWindow, input.timeZone, language);
  const phone = input.clinicPhone ? formatPhone(input.clinicPhone) : null;
  const words = WORDING[language](input.clinicName);

  const text = [
    words.greeting,
    '',
    words.ready(input.clinicName, readyDay),
    words.call(window, phone ?? ''),
    '',
    `${words.noNeed} ${words.otherTime(phone)}`,
    '',
    `- ${input.clinicName}`,
  ].join('\n');

  const clinic = escapeHtml(input.clinicName);
  // tel: links let a patient on a phone call back with one tap
  const phoneHtml = phone ? `<a href="tel:${escapeHtml(input.clinicPhone!)}">${escapeHtml(phone)}</a>` : null;
  const html = `<!doctype html>
<html lang="${language}">
  <body style="font-family: Arial, sans-serif; color: #222; line-height: 1.5;">
    <p>${escapeHtml(words.greeting)}</p>
    <p>${words.ready(clinic, `<strong>${escapeHtml(readyDay)}</strong>`)}</p>
    <p>${words.call(`<strong>${escapeHtml(window)}</strong>`, phoneHtml ?? '')}</p>
    <p>${escapeHtml(words.noNeed)} ${words.otherTime(phoneHtml)}</p>
    <p>- ${clinic}</p>
  </body>
</html>`;

  return { subject: words.subject, text, html, fromName: input.clinicName, replyTo: input.replyToEmail ?? undefined };
};
