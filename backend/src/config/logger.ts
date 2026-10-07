import winston from 'winston';
import path from 'path';
import { env } from './env';

// ============================================
// WINSTON LOGGER SETUP (HIPAA COMPLIANT)
// ============================================

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.errors({ stack: true }),
  winston.format.json(),
  winston.format.printf(({ timestamp, level, message, ...meta }) => {
    return JSON.stringify({
      timestamp,
      level,
      message,
      ...(Object.keys(meta).length > 0 && { meta }),
    });
  })
);

// Only pass AUDIT_LOG entries through to the audit transport
const auditOnly = winston.format((info) => (info.message === 'AUDIT_LOG' ? info : false));

// Create logger instance
const logger = winston.createLogger({
  level: env.LOG_LEVEL || 'info',
  format: logFormat,
  defaultMeta: { service: 'clinic-notify-api' },
  transports: [
    // Console output (development)
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const metaStr = Object.keys(meta).length > 0 ? JSON.stringify(meta) : '';
          return `${timestamp} [${level}]: ${message} ${metaStr}`;
        })
      ),
    }),
  ],
});

// Add file transports in production
if (env.NODE_ENV === 'production') {
  // General application log
  logger.add(
    new winston.transports.File({
      filename: path.join(process.cwd(), 'logs', 'combined.log'),
      level: 'info',
      maxsize: 5242880, // 5MB
      maxFiles: 30, // 30 days of logs
    })
  );

  // Error log
  logger.add(
    new winston.transports.File({
      filename: path.join(process.cwd(), 'logs', 'errors.log'),
      level: 'error',
      maxsize: 5242880,
      maxFiles: 30,
    })
  );

  // HIPAA Audit Log (separate, never rotated or deleted without 6-year retention)
  logger.add(
    new winston.transports.File({
      filename: path.join(process.cwd(), 'logs', 'audit.log'),
      level: 'info',
      format: winston.format.combine(
        auditOnly(),
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        winston.format.json()
      ),
      // Don't rotate audit logs (HIPAA requires 6-year retention)
      maxsize: 52428800, // 50MB per file
      // maxFiles omitted = no automatic deletion
    })
  );
}

// ============================================
// SPECIALIZED AUDIT LOGGER (HIPAA COMPLIANCE)
// ============================================

export const auditLogger = (action: string, resource: string, details: any) => {
  logger.info('AUDIT_LOG', {
    action, // read, write, delete
    resource, // patient, clinic, notification
    timestamp: new Date().toISOString(),
    ...details, // user_id, ip_address, status, etc.
  });
};

// ============================================
// STRUCTURED LOGGING HELPERS
// ============================================

export const logInfo = (message: string, meta?: any) => {
  logger.info(message, meta || {});
};

export const logWarn = (message: string, meta?: any) => {
  logger.warn(message, meta || {});
};

export const logError = (message: string, error?: Error | any, meta?: any) => {
  logger.error(message, {
    error: error?.message || String(error),
    stack: error?.stack,
    ...meta,
  });
};

export const logDebug = (message: string, meta?: any) => {
  if (env.NODE_ENV === 'development') {
    logger.debug(message, meta || {});
  }
};

// ============================================
// HTTP REQUEST LOGGING
// ============================================

export const requestLogger = (req: any, res: any, responseTime: number) => {
  logger.info('HTTP_REQUEST', {
    method: req.method,
    path: req.path,
    statusCode: res.statusCode,
    responseTime: `${responseTime}ms`,
    userAgent: req.get('user-agent'),
    ip: req.ip,
    timestamp: new Date().toISOString(),
  });
};

// ============================================
// SECURITY EVENT LOGGING
// ============================================

export const logSecurityEvent = (event: string, details: any) => {
  logger.warn('SECURITY_EVENT', {
    event, // failed_login, unauthorized_access, rate_limit_exceeded, etc.
    timestamp: new Date().toISOString(),
    ...details,
  });
};

// ============================================
// DATABASE OPERATION LOGGING
// ============================================

export const logDatabaseOperation = (operation: string, table: string, meta?: any) => {
  auditLogger('database', table, {
    operation, // SELECT, INSERT, UPDATE, DELETE
    ...meta,
  });
};

export default logger;