import { Request, Response, NextFunction } from 'express';

interface PgError {
  code?: string;
  constraint?: string;
}

// Postgres error codes meaning "the database cannot serve this right now":
// 57P01 admin shutdown, 57P02 crash shutdown, 57P03 cannot connect now
// (starting up or shutting down), 53300 too many connections, and the 08xxx
// family of connection failures.
const DB_UNAVAILABLE_CODES = new Set([
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
]);

const DB_UNAVAILABLE_MESSAGE =
  /the database system is (shutting down|starting up|in recovery)|terminating connection|Connection terminated|timeout exceeded when trying to connect|not queryable|too many clients/i;

function isDatabaseUnavailable(err: unknown): boolean {
  const e = err as {
    code?: string;
    message?: string;
    port?: number;
    stack?: string;
    errors?: { port?: number }[];
  };
  const dbPort =
    Number(new URL(process.env.DATABASE_URL ?? 'postgres://localhost:5432').port) || 5432;

  if (e.code && DB_UNAVAILABLE_CODES.has(e.code)) {
    return true;
  }
  if (DB_UNAVAILABLE_MESSAGE.test(e.message ?? '')) {
    return true;
  }

  // Network-level failures (refused, reset, broken pipe) are ours only if they
  // clearly belong to the database connection.
  if (e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET' || e.code === 'EPIPE') {
    // The error names the database port (one address)...
    if (e.port === dbPort) {
      return true;
    }
    // ...or lists several addresses (an AggregateError) and one is the database port.
    if (Array.isArray(e.errors) && e.errors.some((inner) => inner.port === dbPort)) {
      return true;
    }
    // A reset on a connection that was already open carries no port, so look at
    // where it came from: the pg library and its pool.
    if (e.code !== 'ECONNREFUSED' && /node_modules[\\/]pg(-pool)?[\\/]/.test(e.stack ?? '')) {
      return true;
    }
  }
  return false;
}

let lastDbLog = 0;

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) {
    return;
  }

  if (err instanceof SyntaxError && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON body' });
    return;
  }

  const pgErr = err as PgError;

  if (pgErr.code === '23505') {
    res.status(409).json({ error: 'Resource already exists' });
    return;
  }

  if (pgErr.code === '22P02') {
    res.status(400).json({ error: 'Invalid input syntax' });
    return;
  }

  // The database is restarting, overloaded or unreachable: ask the client to retry.
  if (isDatabaseUnavailable(err)) {
    const now = Date.now();
    if (now - lastDbLog > 5000) {
      lastDbLog = now;
      console.error('database unavailable:', (err as Error).message || (err as { code?: string }).code);
    }
    res.set('Retry-After', '5');
    res.status(503).json({ error: 'Database temporarily unavailable' });
    return;
  }

  // Redis unreachable or too slow: tell the client holds are unavailable.
  const message = err instanceof Error ? err.message : '';
  if (
    (err as { name?: string }).name === 'MaxRetriesPerRequestError' ||
    /Command timed out|Connection is closed|ECONNREFUSED|ETIMEDOUT/.test(message)
  ) {
    res.status(503).json({ error: 'Holds temporarily unavailable' });
    return;
  }

  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}