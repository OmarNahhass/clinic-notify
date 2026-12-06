import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env';
import { logInfo, logError, requestLogger } from './config/logger';
import { errorHandler, notFoundHandler, asyncHandler } from './middleware/errorHandler';
import { checkDatabaseConnection, closeDatabase } from './services/database';
import { startScheduler } from './services/notification/scheduler';
import { startRetentionJob } from './services/retention';
import authRoutes from './routes/auth';
import integrationRoutes from './routes/integrations';
import notificationRoutes from './routes/notifications';
import callLogRoutes from './routes/callLogs';
import webhookRoutes from './routes/webhooks';
import analyticsRoutes from './routes/analytics';
import adminRoutes from './routes/admin';
import userRoutes from './routes/users';
import orderRoutes from './routes/orders';
import closureRoutes from './routes/closures';
import demoRoutes, { demoGuard, startDemoCleanup } from './routes/demo';
import waitlistRoutes from './routes/waitlist';
import patientStatusRoutes from './routes/patientStatus';

const app: Express = express();

// In production we run behind the AWS load balancer. Trust its X-Forwarded-For header so
// req.ip is the real client IP; otherwise rate limits would lump every user into one IP.
if (env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ============================================
// MIDDLEWARE
// ============================================

// Security middleware
app.use(helmet());
app.use(cors({
  origin: env.CORS_ORIGIN,
  credentials: true,
  // The dashboard is on another origin; without this it can't read the export's file name
  exposedHeaders: ['Content-Disposition'],
}));

// Body parsing middleware
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Request logging middleware (logs once the response has been sent)
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => requestLogger(req, res, Date.now() - start));
  next();
});

// ============================================
// ROUTES
// ============================================

// Health check endpoint (503 when the database is unreachable, so load balancers stop routing here)
app.get('/health', asyncHandler(async (req: Request, res: Response) => {
  const databaseOk = await checkDatabaseConnection();

  res.status(databaseOk ? 200 : 503).json({
    status: databaseOk ? 'ok' : 'degraded',
    database: databaseOk ? 'ok' : 'unreachable',
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    uptime: process.uptime(),
  });
}));

// The public demo turns a few routes off (see routes/demo.ts); without DEMO_MODE this does nothing
app.use(demoGuard);
app.use('/api/v1/demo', demoRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/integrations', integrationRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/tests', callLogRoutes);
app.use('/api/v1/webhooks', webhookRoutes);
app.use('/api/v1/analytics', analyticsRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/users', userRoutes);
app.use('/api/v1/orders', orderRoutes);
app.use('/api/v1/closures', closureRoutes);
app.use('/api/v1/waitlist', waitlistRoutes);
app.use('/api/v1/status', patientStatusRoutes);

// API v1 index
app.get('/api/v1', (req: Request, res: Response) => {
  res.status(200).json({
    message: 'Clinic Notify API v1',
    endpoints: {
      auth: '/api/v1/auth',
      integrations: '/api/v1/integrations',
      notifications: '/api/v1/notifications',
      orders: '/api/v1/orders',
      closures: '/api/v1/closures',
      analytics: '/api/v1/analytics',
      admin: '/api/v1/admin',
    },
  });
});

// ============================================
// ERROR HANDLING (must be registered last)
// ============================================

app.use(notFoundHandler);
app.use(errorHandler);

// ============================================
// SERVER STARTUP
// ============================================

// Don't bind a port when imported by tests (supertest etc.)
if (env.NODE_ENV !== 'test') {
  const server = app.listen(env.PORT, () => {
    logInfo('Clinic Notify API server started', {
      environment: env.NODE_ENV,
      port: env.PORT,
      healthCheck: `http://localhost:${env.PORT}/health`,
    });
  });

  // Sends due patient notifications (every minute by default)
  const stopScheduler = startScheduler(env.SCHEDULER_INTERVAL_SECONDS * 1000);
  // Wipes patient contact info after 90 days without activity (docs/PRIVACY.md)
  const stopRetentionJob = startRetentionJob();
  // The public demo's per-visitor copies are deleted once they expire
  const stopDemoCleanup = env.DEMO_MODE ? startDemoCleanup() : () => {};

  // Graceful shutdown: stop scheduling new sends, stop accepting connections, let in-flight requests finish
  const shutdown = (signal: string) => {
    logInfo(`${signal} received: closing HTTP server`);
    stopScheduler();
    stopRetentionJob();
    stopDemoCleanup();
    server.close(async (err) => {
      if (err) {
        logError('Error during server shutdown', err);
        process.exit(1);
      }
      try {
        await closeDatabase();
        process.exit(0);
      } catch (dbErr) {
        logError('Error closing database connections', dbErr);
        process.exit(1);
      }
    });
    // Force exit if connections don't drain in time
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    logError('Unhandled promise rejection', reason);
  });
}

export default app;
