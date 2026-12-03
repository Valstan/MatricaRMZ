import 'dotenv/config';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describeError, logWarn } from '../utils/logger.js';

const { Pool } = pg;

export const pool = new Pool({
  host: process.env.PGHOST ?? 'localhost',
  port: Number(process.env.PGPORT ?? 5432),
  database: process.env.PGDATABASE ?? 'matricarmz',
  user: process.env.PGUSER ?? 'postgres',
  password: process.env.PGPASSWORD ?? 'postgres',
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined, // PG is 127.0.0.1-only; opt-in PGSSL skips cert-verify by design (see SECURITY.md §PG SSL) — nosemgrep
  // Pool tuning (important for concurrency and avoiding connection storms)
  max: Number(process.env.PGPOOL_MAX ?? 10),
  idleTimeoutMillis: Number(process.env.PGPOOL_IDLE_TIMEOUT_MS ?? 30_000),
  connectionTimeoutMillis: Number(process.env.PGPOOL_CONN_TIMEOUT_MS ?? 5_000),
});

// У пула нет слушателя 'error' по умолчанию, а `emit('error')` без слушателя
// в Node бросает исключение и роняет процесс. Смерть idle-клиента (сокет
// закрыт сервером) переживать не надо — клиент выбрасывается, пул откроет
// новый. Без этой строки обрыв сокета к PostgreSQL убивал бы весь бэкенд.
pool.on('error', (err: unknown) => {
  logWarn('postgres pool: idle client error', describeError(err));
});

export const db = drizzle(pool);


