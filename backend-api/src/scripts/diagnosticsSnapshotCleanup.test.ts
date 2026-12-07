import { describe, expect, it, vi } from 'vitest';

// Инструмент импортирует базу и пул: подменяем, чтобы тест не поднимал соединение.
vi.mock('../database/db.js', () => ({
  db: { select: vi.fn(), delete: vi.fn(), execute: vi.fn() },
  pool: { end: vi.fn(async () => undefined) },
}));

import { DIAGNOSTICS_RETENTION_SCOPES } from '../services/diagnosticsRetentionService.js';
import { parseCleanupArgs } from './diagnosticsSnapshotCleanup.js';

describe('инструмент уборки снимков: разбор флагов', () => {
  it('без флагов — сухой прогон по правилу владельца', () => {
    const args = parseCleanupArgs([]);
    expect(args.apply).toBe(false);
    expect(args.vacuumFull).toBe(false);
    expect(args.days).toBeNull();
    expect(args.scopes).toEqual([...DIAGNOSTICS_RETENTION_SCOPES]);
  });

  it('--apply включает снос, --vacuum-full — отдельный флаг', () => {
    expect(parseCleanupArgs(['--apply']).apply).toBe(true);
    expect(parseCleanupArgs(['--apply']).vacuumFull).toBe(false);
    expect(parseCleanupArgs(['--vacuum-full']).vacuumFull).toBe(true);
  });

  it('scope-ы перечисляются списком и не повторяются', () => {
    expect(parseCleanupArgs(['--scope=ai_agent_rag_fact,ai_agent_metrics']).scopes).toEqual([
      'ai_agent_rag_fact',
      'ai_agent_metrics',
    ]);
    expect(parseCleanupArgs(['--scope=a', '--scope=a']).scopes).toEqual(['a']);
  });

  it('сколько суток хранить — целое число ≥ 1', () => {
    expect(parseCleanupArgs(['--older-than-days=30']).days).toBe(30);
    expect(() => parseCleanupArgs(['--older-than-days=0'])).toThrow(/≥ 1/);
    expect(() => parseCleanupArgs(['--older-than-days=abc'])).toThrow(/≥ 1/);
  });

  it('неизвестный флаг — ошибка, а не тихий сухой прогон', () => {
    expect(() => parseCleanupArgs(['--vacuum'])).toThrow(/неизвестный флаг/);
  });

  it('разделитель `--` (его pnpm передаёт в скрипт как есть) — не флаг', () => {
    const args = parseCleanupArgs(['--', '--scope=ai_agent_rag_fact']);
    expect(args.scopes).toEqual(['ai_agent_rag_fact']);
    expect(args.apply).toBe(false);
  });
});
