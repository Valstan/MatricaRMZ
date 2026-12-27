import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildTokenRecord,
  materializeProfile,
  moscowDate,
  REFRESH_PLACEHOLDER,
  tokenStoreKey,
  TOKEN_CLIENT_ID,
  TOKEN_KEY_PREFIX,
} from './agentProfile.js';

let workDir = '';

beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'minimax-profile-'));
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
});

describe('tokenStoreKey', () => {
  it('выводится из пути и id клиента, как ждёт рантайм MiniMax Code', () => {
    const key = tokenStoreKey('/opt/minimax-accounts/iivanych/data/auth');
    expect(key.startsWith(`${TOKEN_KEY_PREFIX}\0`)).toBe(true);
    expect(key).not.toContain('=');
    // Один и тот же путь — один ключ; разный путь — разный.
    expect(tokenStoreKey('/opt/minimax-accounts/iivanych/data/auth')).toBe(key);
    expect(tokenStoreKey('/opt/minimax-accounts/other/data/auth')).not.toBe(key);
  });
});

describe('buildTokenRecord', () => {
  it('заполняет поля, без которых рантайм отвергает запись', () => {
    const record = buildTokenRecord({ accessToken: 'tok', expiresAtMs: 123 });
    expect(record.accessToken).toBe('tok');
    expect(record.clientId).toBe(TOKEN_CLIENT_ID);
    expect(record.refreshToken).toBe(REFRESH_PLACEHOLDER);
    expect(record.scopes).toEqual(['agent.default']);
    expect(record.audience).toBe('agent-backend');
    expect(record.expiresAtMs).toBe(123);
    expect(record.generation).toBeGreaterThanOrEqual(1);
    expect(record.loginEpoch).toBeTruthy();
  });
});

describe('materializeProfile', () => {
  it('складывает токен-стор и метаданные в рабочую область', async () => {
    const profile = await materializeProfile({
      accountsDir: workDir,
      area: 'iivanych',
      accessToken: 'access-1',
      expiresAtMs: 9_999_999_999_999,
      accountId: 42,
      email: 'pool@example.com',
      nowMs: Date.parse('2026-11-22T12:00:00Z'),
    });

    expect(profile.root).toBe(path.join(workDir, 'iivanych'));
    const store = JSON.parse(await readFile(profile.authPath, 'utf8'));
    const key = tokenStoreKey(path.join(profile.dataDir, 'auth'));
    expect(Object.keys(store.records)).toEqual([key]);
    expect(store.records[key].accessToken).toBe('access-1');
    expect(store.records[key].expiresAtMs).toBe(9_999_999_999_999);

    const state = JSON.parse(await readFile(profile.authStatePath, 'utf8'));
    expect(state.status).toBe('authenticated');
    expect(state.generation).toBe(store.records[key].generation);
    expect(state.expiresAtMs).toBe(9_999_999_999_999);

    if (process.platform !== 'win32') {
      expect((await stat(profile.authPath)).mode & 0o777).toBe(0o600);
      expect((await stat(profile.authStatePath)).mode & 0o777).toBe(0o600);
    }

    const meta = JSON.parse(await readFile(path.join(profile.root, 'profile.json'), 'utf8'));
    expect(meta.karman_account_id).toBe(42);
    expect(meta.email).toBe('pool@example.com');
  });

  it('сохраняет loginEpoch и поднимает generation при замене пары', async () => {
    const first = await materializeProfile({
      accountsDir: workDir,
      area: 'iivanych',
      accessToken: 'access-1',
      expiresAtMs: 111,
    });
    const firstStore = JSON.parse(await readFile(first.authPath, 'utf8'));
    const key = tokenStoreKey(path.join(first.dataDir, 'auth'));
    const firstRecord = firstStore.records[key];

    const second = await materializeProfile({
      accountsDir: workDir,
      area: 'iivanych',
      accessToken: 'access-2',
      expiresAtMs: 222,
    });
    const secondStore = JSON.parse(await readFile(second.authPath, 'utf8'));
    const secondRecord = secondStore.records[key];
    const state = JSON.parse(await readFile(second.authStatePath, 'utf8'));

    expect(secondRecord.accessToken).toBe('access-2');
    expect(secondRecord.loginEpoch).toBe(firstRecord.loginEpoch);
    expect(secondRecord.generation).toBeGreaterThan(firstRecord.generation);
    expect(state.generation).toBe(secondRecord.generation);
    expect(state.expiresAtMs).toBe(222);
  });
});

describe('moscowDate', () => {
  it('считает московские сутки, как у Кармана (used_on)', () => {
    // МСК = UTC+3: сутки в Москве начинаются в 21:00 UTC.
    expect(moscowDate(Date.parse('2026-11-22T20:30:00Z'))).toBe('2026-11-22');
    expect(moscowDate(Date.parse('2026-11-22T21:30:00Z'))).toBe('2026-11-23');
  });
});
