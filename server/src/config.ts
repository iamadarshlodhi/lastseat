// Secrets that appear in this repo or its docs. Never acceptable in production.
const KNOWN_DEV_SECRETS = new Set([
  'dev-only-secret-change-me',
  'test-secret-not-for-production',
  'change-me-to-a-long-random-string',
]);

type Options = { needsJwt: boolean };

// Returns the list of problems instead of exiting, so tests can check it.
export function configProblems(env: NodeJS.ProcessEnv, { needsJwt }: Options): string[] {
  const problems: string[] = [];
  const production = env.NODE_ENV === 'production';

  if (!env.DATABASE_URL) {
    problems.push('DATABASE_URL is not set');
  }
  if (!env.REDIS_URL) {
    problems.push('REDIS_URL is not set');
  }

  if (needsJwt) {
    const secret = env.JWT_SECRET;
    if (!secret) {
      problems.push('JWT_SECRET is not set');
    } else if (production) {
      if (secret.length < 32) {
        problems.push('JWT_SECRET must be at least 32 characters in production');
      }
      if (KNOWN_DEV_SECRETS.has(secret)) {
        problems.push('JWT_SECRET is a development default: generate a real one');
      }
    }
  }

  // A login cookie sent over plain HTTP can be stolen. In production the site
  // must be served over HTTPS, and the cookie must say so.
  if (production && env.COOKIE_SECURE !== 'true') {
    problems.push('COOKIE_SECURE must be "true" in production (serve the site over HTTPS)');
  }

  return problems;
}

// Stops the process with a clear message instead of failing later, at the first login.
export function checkConfig(options: Options): void {
  const problems = configProblems(process.env, options);
  if (problems.length > 0) {
    console.error('Invalid configuration:\n' + problems.map((p) => `  - ${p}`).join('\n'));
    process.exit(1);
  }
}