import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { db } from '../services/database';
import { UnauthorizedError } from './errorHandler';

// ============================================
// AUTHENTICATION
// ============================================
// Two ways to authenticate, both resolving to a clinic:
//   - JWT  (Authorization: Bearer <token>)  -> clinic staff using the dashboard
//   - API key (X-API-Key: cn_live_...)      -> EHR systems / webhooks calling us

export type AuthMethod = 'jwt' | 'api_key';

export interface AuthContext {
  clinicId: string;
  method: AuthMethod;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const JWT_ALGORITHM = 'HS256';
const JWT_ISSUER = 'clinic-notify';
const API_KEY_PREFIX = 'cn_live_';

// ============================================
// JWT
// ============================================

export const signAccessToken = (clinicId: string): string =>
  jwt.sign({}, env.JWT_SECRET, {
    subject: clinicId,
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    expiresIn: env.JWT_EXPIRY as jwt.SignOptions['expiresIn'],
  });

// Returns the clinic ID and when the token was issued (seconds), or null if it is invalid, expired, or forged
const verifyAccessTokenClaims = (token: string): { clinicId: string; issuedAt: number } | null => {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      algorithms: [JWT_ALGORITHM], // never accept "none" or a different algorithm
      issuer: JWT_ISSUER,
    });
    if (typeof payload !== 'object' || !payload.sub || typeof payload.iat !== 'number') return null;
    return { clinicId: payload.sub, issuedAt: payload.iat };
  } catch {
    return null;
  }
};

// Returns the clinic ID, or null if the token is invalid, expired, or forged
export const verifyAccessToken = (token: string): string | null => verifyAccessTokenClaims(token)?.clinicId ?? null;

// A password change logs out every session that existed before it. Tokens only record whole seconds,
// so one issued in the same second as the change still counts (that includes the token handed back by the change itself).
export const issuedBeforePasswordChange = (issuedAt: number, passwordChangedAt: Date | null): boolean =>
  !!passwordChangedAt && issuedAt < Math.floor(passwordChangedAt.getTime() / 1000);

// ============================================
// API KEYS
// ============================================

// API keys are long random strings, so a plain SHA-256 is enough (unlike passwords, no bcrypt needed)
export const hashApiKey = (apiKey: string): string =>
  crypto.createHash('sha256').update(apiKey).digest('hex');

// The raw key is shown to the clinic ONCE; only the hash and a short prefix are stored
export const generateApiKey = () => {
  const key = API_KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  return {
    key,
    hash: hashApiKey(key),
    prefix: key.slice(0, API_KEY_PREFIX.length + 4), // e.g. "cn_live_Ab3x"
  };
};

// ============================================
// MIDDLEWARE
// ============================================

const resolveClinicId = async (req: Request, allowed: AuthMethod[]): Promise<AuthContext> => {
  const header = req.get('authorization');
  const apiKey = req.get('x-api-key');

  if (header?.startsWith('Bearer ') && allowed.includes('jwt')) {
    const claims = verifyAccessTokenClaims(header.slice('Bearer '.length).trim());
    if (!claims) throw UnauthorizedError('Invalid or expired token');

    // Token may outlive the clinic (account deleted) or the password it was issued for
    const clinic = await db('clinics').where({ id: claims.clinicId }).first('id', 'password_changed_at');
    if (!clinic || issuedBeforePasswordChange(claims.issuedAt, clinic.password_changed_at)) {
      throw UnauthorizedError('Invalid or expired token');
    }

    return { clinicId: claims.clinicId, method: 'jwt' };
  }

  if (apiKey && allowed.includes('api_key')) {
    const clinic = await db('clinics').where({ api_key_hash: hashApiKey(apiKey) }).first('id');
    if (!clinic) throw UnauthorizedError('Invalid API key');

    return { clinicId: clinic.id, method: 'api_key' };
  }

  throw UnauthorizedError('Authentication required');
};

// Usage:
//   router.get('/notifications', authenticate(), ...)              // JWT or API key
//   router.get('/auth/me', authenticate(['jwt']), ...)             // dashboard only
//   router.post('/integrations/epic/webhook', authenticate(['api_key']), ...)
export const authenticate = (allowed: AuthMethod[] = ['jwt', 'api_key']) =>
  (req: Request, res: Response, next: NextFunction) => {
    resolveClinicId(req, allowed)
      .then((auth) => {
        req.auth = auth;
        next();
      })
      .catch(next);
  };
