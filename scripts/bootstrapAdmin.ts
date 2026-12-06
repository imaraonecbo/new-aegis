import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { createAuditHash } from '../server/db/auditHash.js';
import { securePostgresPoolConfig } from '../server/db/securePoolConfig.js';

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  const email = process.env.AEGIS_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const fullName = process.env.AEGIS_BOOTSTRAP_ADMIN_NAME?.trim();
  const password = process.env.AEGIS_BOOTSTRAP_ADMIN_PASSWORD;
  if (!connectionString || !email || !fullName || !password) {
    throw new Error('DATABASE_URL and all AEGIS_BOOTSTRAP_ADMIN_* variables are required.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) throw new Error('Administrator email is invalid.');
  if (!fullName || fullName.length > 128) throw new Error('Administrator name must be 1 to 128 characters.');
  if (password.length < 16 || password.length > 128) throw new Error('Bootstrap password must be 16 to 128 characters.');

  const pool = new Pool(securePostgresPoolConfig(connectionString, { max: 1, connectionTimeoutMillis: 5000, application_name: 'aegis-admin-bootstrap' }));
  pool.on('error', () => console.error('[database] An idle PostgreSQL connection failed.'));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(171717, 20261207)');
    const count = await client.query('SELECT COUNT(*)::int AS count FROM users');
    if (Number(count.rows[0].count) !== 0) throw new Error('Initial administrator bootstrap is allowed only when users is empty.');

    const userId = crypto.randomUUID();
    const passwordHash = await bcrypt.hash(password, 12);
    const createdAt = new Date().toISOString();
    await client.query(
      `INSERT INTO users (id, email, password_hash, role, full_name, is_2fa_enabled, created_at, updated_at)
       VALUES ($1, $2, $3, 'ADMIN', $4, FALSE, $5, $5)`,
      [userId, email, passwordHash, fullName, createdAt]
    );

    await client.query('SELECT pg_advisory_xact_lock(171717, 20261206)');
    const previous = await client.query('SELECT current_hash FROM audit_logs ORDER BY id DESC LIMIT 1');
    const prevHash = previous.rows[0]?.current_hash || '0000000000000000000000000000000000000000000000000000000000000000';
    const eventUuid = crypto.randomUUID();
    const auditFields = {
      prev_hash: prevHash,
      event_uuid: eventUuid,
      event_type: 'ADMIN_BOOTSTRAP',
      user_id: userId,
      user_role: 'ADMIN',
      action: 'CREATE_INITIAL_ADMINISTRATOR',
      ip_address: '127.0.0.1',
      details_json: { user_id: userId },
      created_at: createdAt
    };
    const currentHash = createAuditHash(auditFields);
    await client.query(
      `INSERT INTO audit_logs
        (event_uuid, event_type, user_id, user_email, user_role, ip_address, action,
         details_json, prev_hash, current_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
      [eventUuid, auditFields.event_type, userId, email, auditFields.user_role,
        auditFields.ip_address, auditFields.action, JSON.stringify(auditFields.details_json),
        prevHash, currentHash, createdAt]
    );
    await client.query('COMMIT');
    delete process.env.AEGIS_BOOTSTRAP_ADMIN_PASSWORD;
    console.log('Initial administrator created and recorded in the audit chain.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof Error && error.message.startsWith('Initial administrator bootstrap')) throw error;
    throw new Error('Initial administrator bootstrap failed.');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  const message = error instanceof Error && /^(DATABASE_URL|Administrator |Bootstrap password|Initial administrator bootstrap)/.test(error.message)
    ? error.message
    : 'Initial administrator bootstrap failed; verify database connectivity and the applied migrations.';
  console.error(message);
  process.exitCode = 1;
});
