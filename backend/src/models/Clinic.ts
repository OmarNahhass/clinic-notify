// ============================================
// CLINIC MODEL
// ============================================

export type EhrSystem = 'epic' | 'cerner' | 'none';

// Exactly what is stored in the `clinics` table (column names match the database)
export interface ClinicRow {
  id: string;
  name: string;
  email: string; // the clinic's contact address; people log in as users (models/User.ts)
  api_key_hash: string | null;
  api_key_prefix: string | null;
  ehr_system: EhrSystem;
  timezone: string;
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
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
