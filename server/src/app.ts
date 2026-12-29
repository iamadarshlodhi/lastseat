import express from 'express';
import cookieParser from 'cookie-parser';
import { pool } from './db/pool.js';
import { authRouter } from './routes/auth.js';
import { eventsRouter } from './routes/events.js';
import { bookingsRouter } from './routes/bookings.js';
import { errorHandler } from './middleware/errorHandler.js';
import { holdsRouter } from './routes/holds.js';
import { myHoldsRouter } from './routes/myHolds.js';
import os from 'node:os';
import helmet from 'helmet';

export const app = express();

// Behind Nginx, req.ip must be the real client address, not Nginx's.
// TRUST_PROXY=1 means "trust exactly one proxy in front of me". Unset locally.
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) {
  app.set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
}

// Says which instance answered. Each container's hostname is unique.
const instanceId = process.env.INSTANCE_ID || os.hostname();
app.use((_req, res, next) => {
  res.setHeader('X-Instance-Id', instanceId);
  next();
});

app.use(helmet());

app.use(express.json());
app.use(cookieParser());

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'up' });
  } catch {
    res.status(503).json({ status: 'error', db: 'down' });
  }
});

app.use('/api/auth', authRouter);
app.use('/api/events/:eventId/holds', holdsRouter);
app.use('/api/events', eventsRouter);
app.use('/api/bookings', bookingsRouter);
app.use('/api/holds', myHoldsRouter);

app.use(errorHandler);