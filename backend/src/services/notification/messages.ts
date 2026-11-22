import { CallbackWindow, formatCallbackWindow } from './callbackWindow';
import { formatPhone } from '../phone';

// ============================================
// PATIENT MESSAGE TEXT
// ============================================
// Privacy rules (HIPAA minimum necessary):
//   - Never include the test name: SMS is unencrypted and shows on lock screens, and a name
//     like "HIV Panel" would reveal health information. (There is deliberately no testType input.)
//   - Never include the patient's name, results, or anything clinical
//   - Only: clinic name, when results are expected, when we'll call, and the clinic's phone number
// SMS text sticks to the GSM-7 character set (plain "-", no curly quotes or emoji); a single
// non-GSM character makes carriers split messages at 70 characters instead of 160.
// Without a clinic phone, names up to 47 characters keep the SMS to one 160-character segment; with a
// North American phone ("from (416) 555-0123" adds 20), up to 27. Longer ones send as two segments.

export interface MessageInput {
  clinicName: string;
  timeZone: string; // clinic's timezone; all times are shown in it
  resultsReadyAt: Date;
  callbackWindow: CallbackWindow;
  clinicPhone?: string | null; // E.164: the number we call from, and the one to call if the time doesn't work
  replyToEmail?: string | null; // where the patient's reply to the email goes
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
  fromName?: string; // shown as the sender ("Maple Clinic") instead of the bare sending address
  replyTo?: string;
}

const formatDay = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric' }).format(date);

// Replace typographic characters that aren't in GSM-7
const toGsm = (text: string) =>
  text.replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/ | /g, ' ');

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ============================================
// SMS
// ============================================

export const buildSmsText = (input: MessageInput): string => {
  const readyDay = formatDay(input.resultsReadyAt, input.timeZone);
  const window = formatCallbackWindow(input.callbackWindow, input.timeZone);

  // "from <number>" doubles as caller ID and the number to call back, in the fewest characters
  const from = input.clinicPhone ? ` from ${formatPhone(input.clinicPhone)}` : '';
  return toGsm(
    `${input.clinicName}: Your test results are expected by ${readyDay}. ` +
      `We'll call you ${window}${from}. Reply STOP to opt out`
  );
};

// ============================================
// EMAIL
// ============================================

export const buildEmail = (input: MessageInput): EmailContent => {
  const readyDay = formatDay(input.resultsReadyAt, input.timeZone);
  const window = formatCallbackWindow(input.callbackWindow, input.timeZone);

  const phone = input.clinicPhone ? formatPhone(input.clinicPhone) : null;

  const subject = `An update from ${input.clinicName} about your test`;
  const callLine = `A member of our team will call you ${window}${phone ? ` from ${phone}` : ''} to go over them.`;
  const otherTime = phone
    ? `No need to call us in the meantime. If that time does not work for you, call us at ${phone}.`
    : 'No need to call us in the meantime. If that time does not work for you, please contact the clinic.';

  const text = [
    'Hello,',
    '',
    `Your test results from ${input.clinicName} should be ready by ${readyDay}.`,
    callLine,
    '',
    otherTime,
    '',
    `- ${input.clinicName}`,
  ].join('\n');

  const clinic = escapeHtml(input.clinicName);
  // tel: links let a patient on a phone call back with one tap
  const phoneHtml = phone ? `<a href="tel:${escapeHtml(input.clinicPhone!)}">${escapeHtml(phone)}</a>` : '';
  const html = `<!doctype html>
<html>
  <body style="font-family: Arial, sans-serif; color: #222; line-height: 1.5;">
    <p>Hello,</p>
    <p>Your test results from ${clinic} should be ready by <strong>${escapeHtml(readyDay)}</strong>.</p>
    <p>A member of our team will call you <strong>${escapeHtml(window)}</strong>${phone ? ` from ${phoneHtml}` : ''} to go over them.</p>
    <p>No need to call us in the meantime. If that time does not work for you, ${phone ? `call us at ${phoneHtml}` : 'please contact the clinic'}.</p>
    <p>- ${clinic}</p>
  </body>
</html>`;

  return { subject, text, html, fromName: input.clinicName, replyTo: input.replyToEmail ?? undefined };
};
