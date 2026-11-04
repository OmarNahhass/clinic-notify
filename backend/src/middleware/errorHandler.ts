import { Request, Response, NextFunction } from 'express';
import { logError, logSecurityEvent } from '../config/logger';
import { env } from '../config/env';

// ============================================
// CUSTOM ERROR CLASS
// ============================================

export class AppError extends Error {
  constructor(
    public statusCode: number,
    public message: string,
    public code: string = 'internal_error',
    public details?: any
  ) {
    super(message);
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

// ============================================
// HTTP ERROR RESPONSES
// ============================================

export const BadRequestError = (message: string, details?: any) =>
  new AppError(400, message, 'bad_request', details);

export const UnauthorizedError = (message: string = 'Unauthorized') =>
  new AppError(401, message, 'unauthorized');

export const ForbiddenError = (message: string = 'Forbidden') =>
  new AppError(403, message, 'forbidden');

export const NotFoundError = (message: string = 'Not found') =>
  new AppError(404, message, 'not_found');

export const ConflictError = (message: string, details?: any) =>
  new AppError(409, message, 'conflict', details);

export const ValidationError = (message: string, details?: any) =>
  new AppError(422, message, 'validation_error', details);

export const TooManyRequestsError = (message: string = 'Too many requests') =>
  new AppError(429, message, 'rate_limit_exceeded');

export const InternalServerError = (message: string = 'Internal server error') =>
  new AppError(500, message, 'internal_error');

// Joi messages name the field and the rule, not the submitted value, except pattern rules:
//   '"phone" with value "202-555-0142" fails to match the required pattern: ...'
// That value could be PHI (a phone number or email), so it is cut before a message leaves the server.
// Greedy on purpose: cut up to the LAST rule phrase, in case the value itself contains one.
export const scrubValidationMessage = (message: string): string =>
  message.replace(/ with value [\s\S]* (fails to match|matches the inverted)/, ' $1');

const scrubDetail = (detail: unknown) =>
  detail && typeof detail === 'object' && typeof (detail as any).message === 'string'
    ? { ...detail, message: scrubValidationMessage((detail as any).message) }
    : detail;

// ============================================
// GLOBAL ERROR HANDLER MIDDLEWARE
// ============================================

export const errorHandler = (
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) => {
  // Default to 500 Internal Server Error
  let statusCode = err.statusCode || 500;
  let code = err.code || 'internal_error';
  let message = err.message || 'Internal Server Error';
  let details = err.details || null;

  // Log the error
  if (statusCode >= 500) {
    // Server errors
    logError(`${req.method} ${req.path} - ${statusCode}`, err, {
      statusCode,
      code,
      clinicId: req.auth?.clinicId,
      authMethod: req.auth?.method,
      ip: req.ip,
    });
  } else if (statusCode === 401 || statusCode === 403) {
    // Security events
    logSecurityEvent('unauthorized_access', {
      method: req.method,
      path: req.path,
      statusCode,
      clinicId: req.auth?.clinicId,
      authMethod: req.auth?.method,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }

  // Handle specific error types
  if (err instanceof SyntaxError && 'body' in err) {
    // JSON parse error
    statusCode = 400;
    code = 'bad_request';
    message = 'Invalid JSON';
  }

  if (err.code === 'LIMIT_FILE_SIZE') {
    statusCode = 413;
    code = 'file_too_large';
    message = 'File size exceeds maximum allowed';
  }

  // Never expose internals of unexpected server errors outside development:
  // raw DB/driver messages can contain PHI (e.g. column values in constraint errors)
  if (statusCode >= 500 && !(err instanceof AppError) && env.NODE_ENV !== 'development') {
    code = 'internal_error';
    message = 'Internal Server Error';
  }

  // Build response
  const response: any = {
    error: code,
    message: message,
    statusCode: statusCode,
    timestamp: new Date().toISOString(),
  };

  // Field-level details of client errors (which field failed which rule) are returned everywhere,
  // so the dashboard can show them next to the right input
  if (details && statusCode < 500) {
    response.details = Array.isArray(details) ? details.map(scrubDetail) : details;
  }

  // Internals only in development
  if (env.NODE_ENV === 'development') {
    response.stack = err.stack;
    if (details && statusCode >= 500) {
      response.details = details;
    }
  }

  // Send response
  res.status(statusCode).json(response);
};

// ============================================
// ASYNC ROUTE WRAPPER (CATCHES PROMISE REJECTIONS)
// ============================================

export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<any>
) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

// ============================================
// VALIDATION ERROR HANDLER
// ============================================

export const handleValidationError = (schema: any) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const { error, value } = schema.validate(req.body);

    if (error) {
      const details = error.details.map((detail: any) => ({
        field: detail.path.join('.'),
        message: detail.message,
      }));

      throw new AppError(422, 'Validation failed', 'validation_error', details);
    }

    // Attach validated data to request
    (req as any).validatedBody = value;
    next();
  };
};

// ============================================
// 404 NOT FOUND HANDLER
// ============================================

export const notFoundHandler = (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  throw NotFoundError(`Route ${req.method} ${req.path} not found`);
};

export default errorHandler;