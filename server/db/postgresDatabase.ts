import crypto from 'crypto';
import Decimal from 'decimal.js';
import { Pool, PoolClient } from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config';
import { createAuditHash } from './auditHash';
import { securePostgresPoolConfig } from './securePoolConfig';
import type {
  AuditLogParams,
  AuditLogRow,
  CircuitBreakerRow,
  IdempotencyRow,
  LedgerTransactionParams,
  QuantStrategyRow,
  ReconciliationReportRow,
  TreasuryLedgerRow,
  TreasuryReserveRow,
  TreasurySummary,
  WithdrawNetProfitParams,
  UserRow
} from './database';

const ZERO_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
const REQUIRED_MIGRATIONS = [
  'V1.0.0__aegis_quant_core.sql',
  '20261007_strategy_profit_harvesting.sql',
  'V1.1.0__production_controls.sql',
  'V1.2.0__public_schema_rls.sql'
];
const REQUIRED_RLS_TABLES = [
  'aegis_schema_migrations', 'users', 'treasury_reserves', 'treasury_ledger',
  'collateral_positions', 'quant_strategies', 'circuit_breakers', 'idempotency_records',
  'audit_logs', 'reconciliation_reports', 'strategy_performance_metrics',
  'revenue_sweeps', 'portfolio_regime_allocations', 'system_controls'
];

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapAudit(row: any): AuditLogRow {
  return {
    ...row,
    id: Number(row.id),
    details_json: typeof row.details_json === 'string' ? JSON.parse(row.details_json) : row.details_json,
    created_at: iso(row.created_at)!
  };
}

function uuidOrNull(value?: string | null): string | null {
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

export class PostgresAegisDatabase {
  private readonly pool: Pool;
  private initialized = false;

  constructor() {
    if (!config.DATABASE_URL) {
      throw new Error('Production startup blocked: DATABASE_URL is required.');
    }

    this.pool = new Pool(securePostgresPoolConfig(config.DATABASE_URL, {
      min: config.DATABASE_POOL_MIN,
      max: config.DATABASE_POOL_MAX,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      application_name: 'aegis-quant-api'
    }));

    // Pool errors can contain provider details. Keep them out of logs.
    this.pool.on('error', () => console.error('[database] An idle PostgreSQL connection failed.'));
  }

  async initialize(): Promise<void> {
    try {
      await this.pool.query('SELECT 1');
      const table = await this.pool.query(
        "SELECT to_regclass('public.aegis_schema_migrations') AS migration_table"
      );
      if (!table.rows[0]?.migration_table) {
        throw new Error('migration table missing');
      }

      const applied = await this.pool.query(
        'SELECT version, checksum FROM public.aegis_schema_migrations WHERE version = ANY($1::text[])',
        [REQUIRED_MIGRATIONS]
      );
      const appliedVersions = new Map(applied.rows.map((row: { version: string; checksum: string }) => [row.version, row.checksum]));
      for (const version of REQUIRED_MIGRATIONS) {
        const filePath = version === '20261007_strategy_profit_harvesting.sql'
          ? path.join(process.cwd(), 'db', 'migrations', version)
          : path.join(process.cwd(), 'migrations', version);
        const sql = await fs.readFile(filePath, 'utf8');
        const expectedChecksum = crypto.createHash('sha256').update(sql).digest('hex');
        if (appliedVersions.get(version) !== expectedChecksum) {
          throw new Error('required migration is missing or has a different checksum');
        }
      }
      const rls = await this.pool.query(
        `SELECT c.relname, c.relrowsecurity
         FROM pg_class AS c
         JOIN pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND c.relname = ANY($1::text[])`,
        [REQUIRED_RLS_TABLES]
      );
      const enabled = new Map(rls.rows.map((row: { relname: string; relrowsecurity: boolean }) => [row.relname, row.relrowsecurity]));
      if (REQUIRED_RLS_TABLES.some(tableName => enabled.get(tableName) !== true)) {
        throw new Error('required row-level security is missing');
      }
      this.initialized = true;
      const auditChain = await this.verifyAuditChainIntegrity();
      if (!auditChain.isValid) throw new Error('audit chain integrity check failed');
    } catch {
      this.initialized = false;
      await this.pool.end().catch(() => undefined);
      throw new Error('Production startup blocked: PostgreSQL connectivity, schema, migration checksums, or audit-chain integrity validation failed.');
    }
  }

  async close(): Promise<void> {
    this.initialized = false;
    await this.pool.end();
  }

  private assertReady(): void {
    if (!this.initialized) throw new Error('Production database is not initialized.');
  }

  private async appendAuditWithClient(client: PoolClient, params: AuditLogParams): Promise<AuditLogRow> {
    // Serialize appends across all API instances so each hash has one predecessor.
    await client.query('SELECT pg_advisory_xact_lock(171717, 20261206)');
    const last = await client.query(
      'SELECT current_hash FROM audit_logs ORDER BY id DESC LIMIT 1'
    );
    const prevHash: string = last.rows[0]?.current_hash || ZERO_HASH;
    const eventUuid = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const entry = {
      prev_hash: prevHash,
      event_uuid: eventUuid,
      event_type: params.event_type,
      user_id: uuidOrNull(params.user_id),
      user_role: params.user_role,
      action: params.action,
      ip_address: params.ip_address,
      details_json: params.details_json,
      created_at: createdAt
    };
    const currentHash = createAuditHash(entry);
    const inserted = await client.query(
      `INSERT INTO audit_logs
        (event_uuid, event_type, user_id, user_email, user_role, ip_address, user_agent,
         action, details_json, prev_hash, current_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)
       RETURNING *`,
      [eventUuid, params.event_type, uuidOrNull(params.user_id), params.user_email || null,
        params.user_role, params.ip_address, params.user_agent || null, params.action,
        JSON.stringify(params.details_json), prevHash, currentHash, createdAt]
    );
    return mapAudit(inserted.rows[0]);
  }

  async recordAuditLogInternal(params: AuditLogParams): Promise<AuditLogRow> {
    this.assertReady();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const entry = await this.appendAuditWithClient(client, params);
      await client.query('COMMIT');
      return entry;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getAuditLogs(limit = 50, eventType?: string): Promise<AuditLogRow[]> {
    this.assertReady();
    const result = eventType
      ? await this.pool.query('SELECT * FROM audit_logs WHERE event_type = $1 ORDER BY id DESC LIMIT $2', [eventType, limit])
      : await this.pool.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT $1', [limit]);
    return result.rows.map(mapAudit);
  }

  async verifyAuditChainIntegrity(): Promise<{ isValid: boolean; verifiedCount: number; brokenAtId: number | null }> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM audit_logs ORDER BY id ASC');
    let previous = ZERO_HASH;
    for (let index = 0; index < result.rows.length; index++) {
      const entry = mapAudit(result.rows[index]);
      if (entry.prev_hash !== previous || createAuditHash(entry) !== entry.current_hash) {
        return { isValid: false, verifiedCount: index, brokenAtId: entry.id };
      }
      previous = entry.current_hash;
    }
    return { isValid: true, verifiedCount: result.rows.length, brokenAtId: null };
  }

  async getUserByEmail(email: string): Promise<UserRow | undefined> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM users WHERE lower(email) = lower($1) LIMIT 1', [email]);
    const row = result.rows[0];
    return row ? {
      ...row,
      locked_until: iso(row.locked_until),
      last_login_at: iso(row.last_login_at),
      created_at: iso(row.created_at)!,
      updated_at: iso(row.updated_at)!
    } : undefined;
  }

  async getUserById(id: string): Promise<UserRow | undefined> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    const row = result.rows[0];
    return row ? {
      ...row,
      locked_until: iso(row.locked_until),
      last_login_at: iso(row.last_login_at),
      created_at: iso(row.created_at)!,
      updated_at: iso(row.updated_at)!
    } : undefined;
  }

  async updateUserLoginSuccess(userId: string): Promise<void> {
    this.assertReady();
    await this.pool.query(
      'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login_at = NOW(), updated_at = NOW() WHERE id = $1',
      [userId]
    );
  }

  async registerFailedLogin(email: string, maxAttempts = 5, lockoutMinutes = 15): Promise<{ isLocked: boolean; remainingAttempts: number }> {
    this.assertReady();
    const result = await this.pool.query(
      `UPDATE users
       SET failed_login_attempts = failed_login_attempts + 1,
           locked_until = CASE WHEN failed_login_attempts + 1 >= $2
             THEN NOW() + ($3::text || ' minutes')::interval ELSE locked_until END,
           updated_at = NOW()
       WHERE lower(email) = lower($1)
       RETURNING failed_login_attempts, locked_until`,
      [email, maxAttempts, lockoutMinutes]
    );
    const row = result.rows[0];
    if (!row) return { isLocked: false, remainingAttempts: maxAttempts };
    const isLocked = row.locked_until !== null && new Date(row.locked_until).getTime() > Date.now();
    return { isLocked, remainingAttempts: Math.max(0, maxAttempts - Number(row.failed_login_attempts)) };
  }

  async getAllUsers(): Promise<Array<Omit<UserRow, 'password_hash' | 'totp_secret'>>> {
    this.assertReady();
    const result = await this.pool.query(
      `SELECT id, email, role, full_name, is_2fa_enabled, failed_login_attempts,
              locked_until, last_login_at, created_at, updated_at
       FROM users ORDER BY email`
    );
    return result.rows.map(row => ({
      ...row,
      locked_until: iso(row.locked_until),
      last_login_at: iso(row.last_login_at),
      created_at: iso(row.created_at)!,
      updated_at: iso(row.updated_at)!
    }));
  }

  async getTreasurySummary(): Promise<TreasurySummary> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM treasury_reserves ORDER BY bucket_type, id');
    const reserves: TreasuryReserveRow[] = result.rows.map(row => ({
      ...row,
      balance: String(row.balance),
      target_percentage: Number(row.target_percentage),
      last_reconciled_at: iso(row.last_reconciled_at)!,
      updated_at: iso(row.updated_at)!
    }));
    const totals = { OPERATING: new Decimal(0), INSURANCE_RISK: new Decimal(0), COLD_TREASURY: new Decimal(0), REINVESTMENT: new Decimal(0) };
    for (const reserve of reserves) {
      if (reserve.bucket_type in totals) totals[reserve.bucket_type as keyof typeof totals] = totals[reserve.bucket_type as keyof typeof totals].plus(reserve.balance);
    }
    const total = totals.OPERATING.plus(totals.INSURANCE_RISK).plus(totals.COLD_TREASURY).plus(totals.REINVESTMENT);
    const pct = (amount: Decimal) => total.isZero() ? 0 : Math.round(amount.dividedBy(total).times(10000).toNumber()) / 100;
    return {
      operatingReserveUsd: totals.OPERATING.toNumber(),
      riskReserveUsd: totals.INSURANCE_RISK.toNumber(),
      coreTreasuryUsd: totals.COLD_TREASURY.toNumber(),
      strategyReinvestmentUsd: totals.REINVESTMENT.toNumber(),
      totalReserveUsd: total.toNumber(),
      operatingReservePct: pct(totals.OPERATING),
      riskReservePct: pct(totals.INSURANCE_RISK),
      treasuryPct: pct(totals.COLD_TREASURY),
      reinvestmentPct: pct(totals.REINVESTMENT),
      reservesList: reserves
    };
  }

  async getLedgerEntries(limit = 50): Promise<TreasuryLedgerRow[]> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM treasury_ledger ORDER BY created_at DESC, id DESC LIMIT $1', [limit]);
    return result.rows.map(row => ({ ...row, token_amount: String(row.token_amount), usd_value: String(row.usd_value), balance_before_usd: String(row.balance_before_usd), balance_after_usd: String(row.balance_after_usd), block_number: Number(row.block_number || 0), created_at: iso(row.created_at)! }));
  }

  executeLedgerTransaction(_params: LedgerTransactionParams): never {
    throw new Error('Treasury ledger writes are disabled until a verified on-chain settlement provider records confirmed receipts.');
  }

  withdrawNetProfit(_params: WithdrawNetProfitParams): never {
    throw new Error('Treasury withdrawals are disabled until a verified on-chain settlement provider records confirmed receipts.');
  }

  async getCollateralPositions(): Promise<any[]> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM collateral_positions ORDER BY updated_at DESC');
    return result.rows.map(row => {
      const collateralValue = new Decimal(row.collateral_amount).times(row.collateral_price_usd);
      const debtValue = new Decimal(row.borrowed_amount).times(row.borrowed_price_usd);
      const ltv = collateralValue.isZero() ? new Decimal(0) : debtValue.dividedBy(collateralValue);
      const health = debtValue.isZero() ? new Decimal(999) : collateralValue.times(row.liquidation_threshold).dividedBy(debtValue);
      return {
        id: row.id,
        protocol: row.protocol,
        blockchain: row.blockchain,
        collateralAsset: row.collateral_asset,
        collateralAmount: Number(row.collateral_amount),
        collateralValueUsd: collateralValue.toNumber(),
        borrowedAsset: row.borrowed_asset,
        borrowedAmount: Number(row.borrowed_amount),
        borrowedDebtUsd: debtValue.toNumber(),
        ltv: Math.round(ltv.toNumber() * 10000) / 10000,
        liquidationThreshold: Number(row.liquidation_threshold),
        healthFactor: Math.round(health.toNumber() * 10000) / 10000,
        borrowAprPct: Number(row.borrow_apr_pct),
        supplyApyPct: Number(row.supply_apy_pct),
        status: health.lessThan(1.15) ? 'LIQUIDATION_RISK' : health.lessThan(1.35) ? 'CRITICAL_DEFENSE' : health.lessThan(1.5) ? 'WARNING' : 'HEALTHY',
        updated_at: iso(row.updated_at)!
      };
    });
  }

  async getStrategies(): Promise<QuantStrategyRow[]> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM quant_strategies ORDER BY name');
    return result.rows.map(row => ({
      ...row,
      max_leverage: Number(row.max_leverage),
      max_ltv: Number(row.max_ltv),
      min_health_factor: Number(row.min_health_factor),
      current_sharpe: Number(row.current_sharpe),
      current_sortino: Number(row.current_sortino),
      max_drawdown_pct: Number(row.max_drawdown_pct),
      win_rate_pct: Number(row.win_rate_pct),
      last_simulated_return_pct: Number(row.last_simulated_return_pct),
      updated_at: iso(row.updated_at)!
    }));
  }

  async getCircuitBreakers(): Promise<CircuitBreakerRow[]> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM circuit_breakers ORDER BY id');
    return result.rows.map(row => ({ ...row, last_tripped_at: iso(row.last_tripped_at), last_checked_at: iso(row.last_checked_at)! }));
  }

  async toggleCircuitBreaker(id: string, user: { id: string; email: string; role: string; ip: string }): Promise<CircuitBreakerRow> {
    this.assertReady();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query(
        `UPDATE circuit_breakers
         SET is_tripped = NOT is_tripped,
             last_tripped_at = CASE WHEN NOT is_tripped THEN NOW() ELSE last_tripped_at END,
             last_checked_at = NOW()
         WHERE id = $1 RETURNING *`,
        [id]
      );
      if (!result.rows[0]) throw new Error(`Circuit breaker ${id} not found`);
      const breaker = result.rows[0];
      await this.appendAuditWithClient(client, {
        event_type: 'CIRCUIT_BREAKER_TOGGLE', user_id: user.id, user_email: user.email,
        user_role: user.role, ip_address: user.ip,
        action: breaker.is_tripped ? `TRIPPED_CIRCUIT_BREAKER_${id}` : `DISARMED_CIRCUIT_BREAKER_${id}`,
        details_json: { breaker_id: id, breaker_name: breaker.name, is_tripped: breaker.is_tripped, severity: breaker.severity }
      });
      await client.query('COMMIT');
      return { ...breaker, last_tripped_at: iso(breaker.last_tripped_at), last_checked_at: iso(breaker.last_checked_at)! };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getIdempotencyRecord(key: string): Promise<IdempotencyRow | undefined> {
    this.assertReady();
    const result = await this.pool.query('DELETE FROM idempotency_records WHERE idempotency_key = $1 AND expires_at <= NOW() RETURNING idempotency_key', [key]);
    if (result.rowCount) return undefined;
    const lookup = await this.pool.query('SELECT * FROM idempotency_records WHERE idempotency_key = $1', [key]);
    const row = lookup.rows[0];
    return row ? { ...row, expires_at: iso(row.expires_at)!, created_at: iso(row.created_at)! } : undefined;
  }

  async saveIdempotencyRecord(record: IdempotencyRow): Promise<boolean> {
    this.assertReady();
    if (record.response_status === 102) {
      const inserted = await this.pool.query(
        `INSERT INTO idempotency_records
          (idempotency_key, endpoint, request_hash, response_status, response_body, user_id, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING idempotency_key`,
        [record.idempotency_key, record.endpoint, record.request_hash, record.response_status,
          JSON.stringify(record.response_body), record.user_id, record.expires_at, record.created_at]
      );
      return inserted.rowCount === 1;
    }
    const completed = await this.pool.query(
      `UPDATE idempotency_records
       SET response_status = $4, response_body = $5::jsonb, expires_at = $6
       WHERE idempotency_key = $1 AND endpoint = $2 AND request_hash = $3 AND response_status = 102
       RETURNING idempotency_key`,
      [record.idempotency_key, record.endpoint, record.request_hash, record.response_status,
        JSON.stringify(record.response_body), record.expires_at]
    );
    return completed.rowCount === 1;
  }

  async deleteIdempotencyRecord(key: string, requestHash: string): Promise<void> {
    this.assertReady();
    await this.pool.query('DELETE FROM idempotency_records WHERE idempotency_key = $1 AND request_hash = $2 AND response_status = 102', [key, requestHash]);
  }

  async runReconciliationAudit(auditorName = 'AUTOMATED_HOURLY_CRON'): Promise<ReconciliationReportRow> {
    this.assertReady();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const flow = await client.query(
        `SELECT COALESCE(SUM(usd_value) FILTER (WHERE bucket_from IN ('EXTERNAL_DEPOSIT', 'STRATEGY_PROFIT')), 0)::text AS inflows,
                COALESCE(SUM(usd_value) FILTER (WHERE bucket_to = 'EXTERNAL_WITHDRAWAL'), 0)::text AS outflows
         FROM treasury_ledger`
      );
      const reserves = await client.query('SELECT COALESCE(SUM(balance), 0)::text AS total FROM treasury_reserves');
      const inflows = new Decimal(flow.rows[0].inflows);
      const outflows = new Decimal(flow.rows[0].outflows);
      const actual = new Decimal(reserves.rows[0].total);
      const expected = inflows.minus(outflows);
      const discrepancy = actual.minus(expected).abs();
      const report = await client.query(
        `INSERT INTO reconciliation_reports
          (total_ledger_inflows_usd, total_ledger_outflows_usd, expected_net_balance_usd,
           actual_reserves_balance_usd, discrepancy_usd, is_balanced, audited_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [inflows.toFixed(6), outflows.toFixed(6), expected.toFixed(6), actual.toFixed(6), discrepancy.toFixed(6), discrepancy.lessThan(0.01), auditorName]
      );
      await client.query('COMMIT');
      const row = report.rows[0];
      return { ...row, id: String(row.id), total_ledger_inflows_usd: String(row.total_ledger_inflows_usd), total_ledger_outflows_usd: String(row.total_ledger_outflows_usd), expected_net_balance_usd: String(row.expected_net_balance_usd), actual_reserves_balance_usd: String(row.actual_reserves_balance_usd), discrepancy_usd: String(row.discrepancy_usd), created_at: iso(row.created_at)! };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getReconciliationReports(limit = 10): Promise<ReconciliationReportRow[]> {
    this.assertReady();
    const result = await this.pool.query('SELECT * FROM reconciliation_reports ORDER BY created_at DESC LIMIT $1', [limit]);
    return result.rows.map(row => ({ ...row, id: String(row.id), total_ledger_inflows_usd: String(row.total_ledger_inflows_usd), total_ledger_outflows_usd: String(row.total_ledger_outflows_usd), expected_net_balance_usd: String(row.expected_net_balance_usd), actual_reserves_balance_usd: String(row.actual_reserves_balance_usd), discrepancy_usd: String(row.discrepancy_usd), created_at: iso(row.created_at)! }));
  }

  async getEmergencyPaused(): Promise<boolean> {
    this.assertReady();
    const result = await this.pool.query("SELECT value_json FROM system_controls WHERE control_key = 'global_emergency_paused'");
    const value = result.rows[0]?.value_json;
    return typeof value === 'boolean' ? value : value?.paused === true;
  }

  async setEmergencyPaused(paused: boolean, params: { user: { id: string; email: string; role: string; ip: string }; reason: string }): Promise<boolean> {
    this.assertReady();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO system_controls (control_key, value_json, updated_at)
         VALUES ('global_emergency_paused', $1::jsonb, NOW())
         ON CONFLICT (control_key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
        [JSON.stringify({ paused })]
      );
      await this.appendAuditWithClient(client, {
        event_type: 'EMERGENCY_KILLSWITCH_TRIGGER', user_id: params.user.id,
        user_email: params.user.email, user_role: params.user.role, ip_address: params.user.ip,
        action: paused ? 'ACTIVATED_GLOBAL_EMERGENCY_KILLSWITCH' : 'DEACTIVATED_GLOBAL_EMERGENCY_KILLSWITCH',
        details_json: { reason: params.reason, state: paused }
      });
      await client.query('COMMIT');
      return paused;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
