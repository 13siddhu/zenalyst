import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const connectionString =
  process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/zenalyst_mis';

export const pool = new Pool({ connectionString });

/**
 * Executes src/db/schema.sql idempotently to initialize all tables and indexes.
 */
export async function initSchema() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const ddl = await fs.readFile(schemaPath, 'utf8');
  await pool.query(ddl);
  console.log('[db] Schema initialized successfully.');
}

/**
 * Gracefully closes the PostgreSQL connection pool.
 */
export async function closePool() {
  await pool.end();
}

