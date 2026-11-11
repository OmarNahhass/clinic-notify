// ============================================
// USER MODEL (clinic staff)
// ============================================

export type UserRole = 'admin' | 'staff';

// Exactly what is stored in the `users` table
export interface UserRow {
  id: string;
  clinic_id: string;
  email: string;
  name: string;
  role: UserRole;
  password_hash: string | null; // null until an invited user sets their password
  password_changed_at: Date | null; // login tokens issued before this are rejected
  deactivated_at: Date | null;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export type UserStatus = 'active' | 'invited' | 'deactivated';

// What the API returns: never the password hash
export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export const userStatus = (row: Pick<UserRow, 'deactivated_at' | 'password_hash'>): UserStatus =>
  row.deactivated_at ? 'deactivated' : row.password_hash ? 'active' : 'invited';

export const toUser = (row: UserRow): User => ({
  id: row.id,
  email: row.email,
  name: row.name,
  role: row.role,
  status: userStatus(row),
  lastLoginAt: row.last_login_at,
  createdAt: row.created_at,
});
