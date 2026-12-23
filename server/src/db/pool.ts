import { Pool } from 'pg';

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  // Do not wait forever for a free connection: fail the request after 5 seconds.
  connectionTimeoutMillis: 5000,
  // Abort any query that runs longer than 10 seconds.
  statement_timeout: 10_000,
  // Never let a client hold a transaction open for more than 15 seconds.
  idle_in_transaction_session_timeout: 15_000,
});

// When Postgres restarts, connections sitting idle in the pool die. The pool
// reports each one as an 'error' event. With no listener, Node treats that as an
// unhandled error and exits the whole process. The pool has already removed the dead
// connection, so logging is all that is needed: the next query opens a new one.
let lastLog = 0;
pool.on('error', (err) => {
  const now = Date.now();
  if (now - lastLog > 5000) {
    lastLog = now;
    console.error('postgres pool error (connection dropped):', err.message);
  }
});