import { Request, Response, NextFunction } from 'express';

interface PgError {
  code?: string;
  constraint?: string;
}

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