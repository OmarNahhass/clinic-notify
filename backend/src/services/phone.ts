// ============================================
// PHONE NUMBERS
// ============================================

// Numbers are stored in E.164 ("+14165550123"). People type them every which way, and North American
// numbers usually come without the country code: "(416) 555-0123", "416-555-0123", "1 416 555 0123".
// Returns undefined if the input can't be a phone number.
export const toE164 = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return digits.length >= 8 && digits.length <= 15 && digits[0] !== '0' ? `+${digits}` : undefined;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return undefined;
};

// For people to read: North American numbers as "(416) 555-0123", others as stored
export const formatPhone = (e164: string): string => {
  const nanp = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return nanp ? `(${nanp[1]}) ${nanp[2]}-${nanp[3]}` : e164;
};

// Joi rule for an optional phone field: accepts any common format, stores E.164, '' or null clears it
export const optionalPhoneRule = (Joi: typeof import('joi')) =>
  Joi.string().trim().max(30).allow('', null)
    .custom((value: string, helpers) => toE164(value) ?? helpers.error('any.invalid'))
    .messages({ 'any.invalid': '{#label} must be a phone number, e.g. (416) 555-0123' });
