import type { PoolConfig } from 'pg';

const sslOverrideParameters = ['sslmode', 'sslcert', 'sslkey', 'sslrootcert'];

export function securePostgresPoolConfig(connectionString: string, options: PoolConfig = {}): PoolConfig {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL is invalid.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use the PostgreSQL protocol.');
  }
  if (sslOverrideParameters.some(parameter => parsed.searchParams.has(parameter))) {
    throw new Error('DATABASE_URL must omit SSL override parameters; AEGIS enforces certificate-validated TLS.');
  }

  return {
    ...options,
    connectionString,
    ssl: { rejectUnauthorized: true }
  };
}
