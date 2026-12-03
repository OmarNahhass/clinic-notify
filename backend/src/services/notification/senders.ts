import twilio from 'twilio';
import sgMail from '@sendgrid/mail';
import { env } from '../../config/env';
import { logInfo } from '../../config/logger';
import { maskEmail, maskPhone } from '../../models/Patient';
import { EmailContent } from './messages';

// ============================================
// MESSAGE SENDERS
// ============================================
// Real providers (Twilio SMS, SendGrid email) when their credentials are configured.
// Otherwise, outside production, a console sender that logs instead of sending, so
// development never texts or emails a real person.
// In production, missing credentials are an error: we never silently skip messages.

export interface SendResult {
  providerMessageId: string;
}

export interface SmsSender {
  readonly name: string;
  sendSms(to: string, body: string): Promise<SendResult>;
}

export interface EmailSender {
  readonly name: string;
  sendEmail(to: string, content: EmailContent): Promise<SendResult>;
}

// Provider error, reduced to safe details. Provider messages can echo the recipient's phone
// or email ("The 'To' number +1202... is not valid"), so the raw text is never stored.
export class SendError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean, // false = will never succeed (e.g. invalid number)
    public readonly code?: number | string // the provider's own error code, e.g. Twilio 21610
  ) {
    super(message);
    this.name = 'SendError';
    Object.setPrototypeOf(this, SendError.prototype);
  }
}

// 429 (rate limited), 5xx and network failures may succeed later; other 4xx won't
const isRetryableStatus = (status?: number) => status === undefined || status === 429 || status >= 500;

// ============================================
// CONSOLE (development)
// ============================================

let consoleCounter = 0;

export const consoleSmsSender: SmsSender = {
  name: 'console',
  async sendSms(to, body) {
    const id = `console-sms-${++consoleCounter}`;
    logInfo('[DEV] SMS not sent (console sender)', { to: maskPhone(to), body, id });
    return { providerMessageId: id };
  },
};

export const consoleEmailSender: EmailSender = {
  name: 'console',
  async sendEmail(to, content) {
    const id = `console-email-${++consoleCounter}`;
    logInfo('[DEV] Email not sent (console sender)', { to: maskEmail(to), subject: content.subject, text: content.text, id });
    return { providerMessageId: id };
  },
};

// ============================================
// TWILIO (SMS)
// ============================================

const createTwilioSender = (): SmsSender => {
  const client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
  // Delivery receipts go to routes/webhooks.ts. Without a public URL (local dev), Twilio can't reach
  // us, so we don't ask for receipts and notifications simply stay "sent".
  const statusCallback = env.PUBLIC_BASE_URL ? `${env.PUBLIC_BASE_URL}/api/v1/webhooks/twilio/status` : undefined;
  return {
    name: 'twilio',
    async sendSms(to, body) {
      try {
        const message = await client.messages.create({
          to,
          from: env.TWILIO_PHONE_NUMBER,
          body,
          ...(statusCallback && { statusCallback }),
        });
        return { providerMessageId: message.sid };
      } catch (err: any) {
        // Twilio error codes are documented at twilio.com/docs/api/errors (e.g. 21211 = invalid number)
        throw new SendError(`Twilio error ${err.code ?? 'unknown'} (HTTP ${err.status ?? 'n/a'})`, isRetryableStatus(err.status), err.code);
      }
    },
  };
};

// ============================================
// SENDGRID (email)
// ============================================

const createSendGridSender = (): EmailSender => {
  sgMail.setApiKey(env.SENDGRID_API_KEY);
  return {
    name: 'sendgrid',
    async sendEmail(to, content) {
      try {
        const [response] = await sgMail.send({
          to,
          // The verified sending address, shown under the clinic's name
          from: content.fromName ? { email: env.SENDGRID_FROM_EMAIL, name: content.fromName } : env.SENDGRID_FROM_EMAIL,
          ...(content.replyTo && { replyTo: content.replyTo }),
          subject: content.subject,
          text: content.text,
          html: content.html,
          // No tracking pixels or rewritten links: they leak when/where a patient opens the email
          trackingSettings: {
            clickTracking: { enable: false, enableText: false },
            openTracking: { enable: false },
          },
        });
        return { providerMessageId: String(response.headers['x-message-id'] ?? '') };
      } catch (err: any) {
        throw new SendError(`SendGrid error (HTTP ${err.code ?? 'n/a'})`, isRetryableStatus(err.code));
      }
    },
  };
};

// ============================================
// SELECTION
// ============================================

let smsSender: SmsSender | null = null;
let emailSender: EmailSender | null = null;

export const getSmsSender = (): SmsSender => {
  if (smsSender) return smsSender;
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_PHONE_NUMBER) {
    smsSender = createTwilioSender();
  } else if (env.NODE_ENV === 'production' && !env.DEMO_MODE) {
    throw new Error('Twilio is not configured (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER)');
  } else {
    smsSender = consoleSmsSender;
  }
  return smsSender;
};

export const getEmailSender = (): EmailSender => {
  if (emailSender) return emailSender;
  if (env.SENDGRID_API_KEY && env.SENDGRID_FROM_EMAIL) {
    emailSender = createSendGridSender();
  } else if (env.NODE_ENV === 'production' && !env.DEMO_MODE) {
    throw new Error('SendGrid is not configured (SENDGRID_API_KEY, SENDGRID_FROM_EMAIL)');
  } else {
    emailSender = consoleEmailSender;
  }
  return emailSender;
};
