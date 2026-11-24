import { encryptOptional, decryptOptional, hashIdentifier } from '../services/crypto';
import { Language } from './Clinic';

// ============================================
// PATIENT MODEL
// ============================================
// Three shapes, from most to least sensitive:
//   PatientRow     - database row; contact info is ciphertext only
//   Patient        - decrypted, for internal use only (sending SMS/email). Never return it from the API.
//   PatientSummary - safe for the dashboard API; contact info masked

export type NotificationChannel = 'sms' | 'email' | 'both';

// Exactly what is stored in the `patients` table
export interface PatientRow {
  id: string;
  clinic_id: string;
  ehr_patient_id_hash: string;
  name_encrypted: string | null;
  phone_encrypted: string | null;
  email_encrypted: string | null;
  preferred_channel: NotificationChannel;
  language: Language | null; // null: the clinic's language
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

export interface Patient {
  id: string;
  clinicId: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  preferredChannel: NotificationChannel;
  createdAt: Date;
  updatedAt: Date;
}

export interface PatientSummary {
  id: string;
  clinicId: string;
  phoneMasked: string | null; // "***-***-0142"
  emailMasked: string | null; // "j***@example.com"
  preferredChannel: NotificationChannel;
  createdAt: Date;
}

// Input for creating a patient (plaintext, as received from the EHR)
export interface NewPatient {
  clinicId: string;
  ehrPatientId: string;
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  preferredChannel?: NotificationChannel;
  language?: Language;
}

// ============================================
// CONVERSIONS
// ============================================

// Encrypts contact info and hashes the EHR ID; the result can be inserted directly
export const toPatientInsert = (input: NewPatient) => ({
  clinic_id: input.clinicId,
  ehr_patient_id_hash: hashIdentifier(input.ehrPatientId),
  name_encrypted: encryptOptional(input.name),
  phone_encrypted: encryptOptional(input.phone),
  email_encrypted: encryptOptional(input.email),
  preferred_channel: input.preferredChannel ?? 'sms',
  language: input.language ?? null,
});

export const toPatient = (row: PatientRow): Patient => ({
  id: row.id,
  clinicId: row.clinic_id,
  name: decryptOptional(row.name_encrypted),
  phone: decryptOptional(row.phone_encrypted),
  email: decryptOptional(row.email_encrypted),
  preferredChannel: row.preferred_channel,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const toPatientSummary = (row: PatientRow): PatientSummary => {
  const patient = toPatient(row);
  return {
    id: patient.id,
    clinicId: patient.clinicId,
    phoneMasked: maskPhone(patient.phone),
    emailMasked: maskEmail(patient.email),
    preferredChannel: patient.preferredChannel,
    createdAt: patient.createdAt,
  };
};

// ============================================
// MASKING
// ============================================

export const maskPhone = (phone: string | null): string | null => {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
};

export const maskEmail = (email: string | null): string | null => {
  if (!email) return null;
  const [local, domain] = email.split('@');
  return domain ? `${local.charAt(0)}***@${domain}` : '***';
};
