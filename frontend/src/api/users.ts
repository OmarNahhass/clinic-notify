import { api } from './client';
import { User } from './auth';

// Staff management, admins only (docs/API.md#staff-admins-only)

export const listUsers = async () => (await api.get<{ users: User[] }>('/users')).data.users;

export const inviteUser = async (input: { email: string; name: string; role: User['role'] }) =>
  (await api.post<{ user: User }>('/users', input)).data.user;

export const updateUser = async (id: string, changes: { name?: string; role?: User['role']; active?: boolean }) =>
  (await api.patch<{ user: User }>(`/users/${id}`, changes)).data.user;

export const resendInvite = async (id: string) => (await api.post<{ user: User }>(`/users/${id}/invite`)).data.user;
