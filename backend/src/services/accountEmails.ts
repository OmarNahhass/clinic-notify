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

export const buildInviteEmail = (clinicName: string, inviterName: string, inviteUrl: string, validHours: number): EmailContent => {
  const clinic = escapeHtml(clinicName);
  const inviter = escapeHtml(inviterName);
  const url = escapeHtml(inviteUrl);
  return {
    subject: `You're invited to ${clinicName} on Clinic Notify`,
    text:
      `${inviterName} invited you to join ${clinicName} on Clinic Notify, where the clinic tracks patient callbacks.\n\n` +
      `To set your password and sign in, open this link within ${validHours} hours:\n${inviteUrl}\n\n` +
      'The link works once. If you were not expecting this, ignore this email.',
    html:
      `<p>${inviter} invited you to join ${clinic} on Clinic Notify, where the clinic tracks patient callbacks.</p>` +
      `<p><a href="${url}">Set your password</a> (the link works once, for ${validHours} hours).</p>` +
      '<p>If you were not expecting this, ignore this email.</p>',
  };
};
