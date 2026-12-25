import { Pool, type PoolClient } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL environment variable is required');
}

export const pool = new Pool({
  connectionString,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
});

export interface RlsContext {
  dbRole: 'talentra_admin' | 'talentra_app' | 'talentra_analytics' | 'talentra_auditor' | 'talentra_bi_reader';
  userId?: number | null;
  accountId?: number | null;
  organisationId?: number | null;
  organisationType?: string | null;
  roleCode?: string | null;
}

/**
 * Executes a callback inside a PostgreSQL transaction with transaction-local
 * SET LOCAL ROLE and RLS session GUCs so security context can NEVER leak across
 * pooled connections.
 */
export async function withRlsTransaction<T>(
  ctx: RlsContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Transaction-local role & GUCs (automatically reset on COMMIT or ROLLBACK)
    await client.query(`SET LOCAL ROLE ${ctx.dbRole}`);
    await client.query(`SELECT set_config('app.current_user_id', $1, true)`, [
      ctx.userId ? String(ctx.userId) : '',
    ]);
    await client.query(`SELECT set_config('app.current_account_id', $1, true)`, [
      ctx.accountId ? String(ctx.accountId) : '',
    ]);
    await client.query(`SELECT set_config('app.current_org_id', $1, true)`, [
      ctx.organisationId ? String(ctx.organisationId) : '',
    ]);
    const upperRole = ctx.roleCode ? ctx.roleCode.toUpperCase() : '';
    const normalizedRole =
      upperRole === 'SYSTEM_ADMIN'
        ? 'super_admin'
        : upperRole === 'HIRING_MANAGER'
          ? ctx.organisationType === 'PUBLIC_SECTOR'
            ? 'placement_officer'
            : 'employer'
          : ctx.roleCode
            ? ctx.roleCode.toLowerCase()
            : '';
    await client.query(`SELECT set_config('app.current_role', $1, true)`, [
      normalizedRole,
    ]);

    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
