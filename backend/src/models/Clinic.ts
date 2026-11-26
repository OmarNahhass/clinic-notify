import type { Province } from '../services/notification/holidays';

// ============================================
// CLINIC MODEL
// ============================================

export type EhrSystem = 'epic' | 'cerner' | 'none';
export type Language = 'en' | 'fr'; // language of patient messages
export type { Province };

// Exactly what is stored in the `clinics` table (column names match the database)
export interface ClinicRow {
  id: string;
  name: string;
  email: string; // the clinic's contact address; people log in as users (models/User.ts)
  api_key_hash: string | null;
  api_key_prefix: string | null;
  ehr_system: EhrSystem;
  timezone: string;
  phone: string | null; // E.164; shown to patients as the number to call and the one we call from
  reply_to_email: string | null; // where patients' email replies go
  language: Language; // default for patient messages; a patient can have their own
  province: Province | null; // decides which statutory holidays have no callbacks
  created_at: Date;
  updated_at: Date;
}

// What the API returns: no password hash or API key hash, ever
export interface Clinic {
  id: string;
  name: string;
  email: string;
  apiKeyPrefix: string | null;
  ehrSystem: EhrSystem;
  timezone: string;
  phone: string | null;
  replyToEmail: string | null;
  language: Language;
  province: Province | null;
  createdAt: Date;
  updatedAt: Date;
}

export const toClinic = (row: ClinicRow): Clinic => ({
  id: row.id,
  name: row.name,
  email: row.email,
  apiKeyPrefix: row.api_key_prefix,
  ehrSystem: row.ehr_system,
  timezone: row.timezone,
  phone: row.phone,
  replyToEmail: row.reply_to_email,
  language: row.language,
  province: row.province,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
