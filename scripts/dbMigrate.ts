import crypto from 'crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Pool } from 'pg';
import { securePostgresPoolConfig } from '../server/db/securePoolConfig.js';

const migrations = [
  'V1.0.0__aegis_quant_core.sql',
  '20261007_strategy_profit_harvesting.sql',
  'V1.1.0__production_controls.sql',
  'V1.2.0__public_schema_rls.sql'
];

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required.');

  const root = process.cwd();
  const pool = new Pool(securePostgresPoolConfig(connectionString, {
    max: 1,
    connectionTimeoutMillis: 5000,
    application_name: 'aegis-quant-migrator'
  }));
  pool.on('error', () => console.error('[database] An idle PostgreSQL connection failed.'));

  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS public.aegis_schema_migrations (
      version TEXT PRIMARY KEY,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);

    for (const version of migrations) {
      const filePath = version === '20261007_strategy_profit_harvesting.sql'
        ? path.join(root, 'db', 'migrations', version)
        : path.join(root, 'migrations', version);
      const sql = await fs.readFile(filePath, 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      const alreadyApplied = await pool.query('SELECT checksum FROM public.aegis_schema_migrations WHERE version = $1', [version]);
      if (alreadyApplied.rows[0]) {
        if (alreadyApplied.rows[0].checksum !== checksum) {
          throw new Error(`Migration checksum mismatch: ${version}`);
        }
        console.log(`Verified ${version}`);
        continue;
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(171717, 20261205)');
        const raced = await client.query('SELECT checksum FROM public.aegis_schema_migrations WHERE version = $1', [version]);
        if (raced.rows[0]) {
          if (raced.rows[0].checksum !== checksum) throw new Error(`Migration checksum mismatch: ${version}`);
          await client.query('COMMIT');
          console.log(`Verified ${version}`);
          continue;
        }
        await client.query(sql);
        await client.query('INSERT INTO public.aegis_schema_migrations(version, checksum) VALUES ($1, $2)', [version, checksum]);
        await client.query('COMMIT');
        console.log(`Applied ${version}`);
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: any) => {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? ` code=${error.code}` : '';
  console.error(`AEGIS database migration failed.${code} ${error instanceof Error && error.message.startsWith('Migration checksum mismatch:') ? error.message : ''}`.trim());
  process.exitCode = 1;
});
