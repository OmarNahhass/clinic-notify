import axios, { AxiosError } from 'axios';
import { pick } from '../i18n';
import { commonText } from '../i18n/common';

// ============================================
// API CLIENT
// ============================================
// One axios instance for the backend. The login token is attached to every request, and any 401
// (expired or revoked token) ends the session everywhere in the app via onUnauthorized.

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL ?? 'http://localhost:5000/api/v1',
  timeout: 15_000,
});

let token: string | null = null;
let onUnauthorized: () => void = () => {};

export const setAuthToken = (value: string | null) => {
  token = value;
};
export const setUnauthorizedHandler = (handler: () => void) => {
  onUnauthorized = handler;
};

api.interceptors.request.use((config) => {
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(undefined, (error: AxiosError) => {
  // A wrong password on the login form is also a 401, but there is no session to end then
  if (error.response?.status === 401 && token) onUnauthorized();
  return Promise.reject(error);
});

// ============================================
// ERRORS
// ============================================
// Matches the backend error shape (docs/API.md#errors)

export interface FieldError {
  field: string;
  message: string;
}

export interface ApiError {
  status: number | null; // null = no response (network down, timeout)
  message: string;
  fields: FieldError[];
}

// Joi messages quote the field name ('"password" length must be...'); drop the quotes for display
const tidy = (message: string) => message.replace(/^"([^"]+)"\s*/, (_m, field: string) => `${field.split('.').pop()} `);

export const toApiError = (err: unknown): ApiError => {
  if (axios.isAxiosError(err)) {
    if (!err.response) return { status: null, message: pick(commonText).cannotReach, fields: [] };
    const body = err.response.data as { message?: string; details?: FieldError[] } | undefined;
    return {
      status: err.response.status,
      message: body?.message ?? pick(commonText).somethingWrong,
      fields: Array.isArray(body?.details) ? body.details.map((d) => ({ field: d.field, message: tidy(d.message) })) : [],
    };
  }
  return { status: null, message: pick(commonText).somethingWrong, fields: [] };
};
