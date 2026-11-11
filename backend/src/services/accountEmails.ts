import { EmailContent } from './notification/messages';

// ============================================
// ACCOUNT EMAILS (to clinic staff, never patients)
// ============================================

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const buildPasswordResetEmail = (clinicName: string, resetUrl: string, validMinutes: number): EmailContent => {
  const name = escapeHtml(clinicName);
  const url = escapeHtml(resetUrl);
  return {
    subject: 'Reset your Clinic Notify password',
    text:
      `Someone asked to reset the password for ${clinicName} on Clinic Notify.\n\n` +
      `To choose a new password, open this link within ${validMinutes} minutes:\n${resetUrl}\n\n` +
      'The link works once. If you did not ask for this, ignore this email; your password stays the same.',
    html:
      `<p>Someone asked to reset the password for ${name} on Clinic Notify.</p>` +
      `<p><a href="${url}">Choose a new password</a> (the link works once, for ${validMinutes} minutes).</p>` +
      '<p>If you did not ask for this, ignore this email; your password stays the same.</p>',
  };
};
