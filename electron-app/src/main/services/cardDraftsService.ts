import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { hostname } from 'node:os';

import { cardDrafts } from '../database/schema.js';
import { getSession } from './authService.js';
import { SettingsKey, settingsGetString } from './settingsStore.js';
import { cardDraftId, isLegacySharedDraftId } from './cardDraftIdentity.js';

// Черновики/recovery-снимки карточек в работе (Phase 3). Owner-private, синкается между ПК
// оператора. card_id — id целевого документа (может ещё не существовать). См.
// docs/plans/_archive/drafts-no-empty-cards-recovery-2026-06.md.
//
// ЧЕРНОВИК ПРИНАДЛЕЖИТ МАШИНЕ, А НЕ ЛОГИНУ (03.12.2026): логин один на двух
// машинах — разрешённое состояние (решение владельца), и раньше черновики были
// общими: обе машины правили ОДНУ строку `card_drafts`, сервер отдавал одну по
// LWW, правка второй терялась, а её строка висела в `pending` вечно.
// Теперь id черновика — детерминированный (машина + карточка), см.
// `cardDraftIdentity.ts`. Серверная схема не менялась.

function nowMs() {
  return Date.now();
}

async function currentUser(db: BetterSQLite3Database): Promise<{ id: string } | null> {
  const s = await getSession(db).catch(() => null);
  const u = s?.user;
  if (!u?.id) return null;
  return { id: String(u.id) };
}

/**
 * Идентичность машины: `clientId` — один на рабочее место, живёт в sidecar
 * (`%APPDATA%\MatricaRMZ\client-id.json`) и переживает пересборку локальной БД.
 * Без него черновики машин слиплись бы обратно (старая беда) — поэтому есть
 * запасной путь «имя хоста».
 */
async function machineId(db: BetterSQLite3Database): Promise<string> {
  const raw = await settingsGetString(db, SettingsKey.ClientId).catch(() => null);
  const id = String(raw ?? '').trim();
  if (id) return id;
  return `host-${String(hostname() ?? '').trim() || 'unknown'}`;
}

export type CardDraftRecord = {
  id: string;
  cardType: string;
  cardId: string;
  kind: 'recovery' | 'explicit';
  title: string | null;
  payloadJson: string | null;
  baseUpdatedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

function mapRow(row: any): CardDraftRecord {
  return {
    id: String(row.id),
    cardType: String(row.cardType),
    cardId: String(row.cardId),
    kind: row.kind === 'explicit' ? 'explicit' : 'recovery',
    title: row.title == null ? null : String(row.title),
    payloadJson: row.payloadJson == null ? null : String(row.payloadJson),
    baseUpdatedAt: row.baseUpdatedAt == null ? null : Number(row.baseUpdatedAt),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

type SaveArgs = {
  cardType: string;
  cardId: string;
  kind?: 'recovery' | 'explicit';
  title?: string | null;
  payloadJson?: string | null;
  baseUpdatedAt?: number | null;
};

/**
 * Какие черновики видит ЭТА машина.
 *
 *  - свои: id посчитан для этой машины (`cardDraftId`);
 *  - общие старые: id — случайный uuid v4 (схема, где черновик был один на
 *    логин). Их видно всем машинам логина — иначе несохранённая работа пропала
 *    бы молча; при этом правило «свой важнее» не даёт показать общий рядом с
 *    собственным.
 *  - чужие машинные — не видны: у каждой машины своя работа.
 */
function pickVisibleDrafts(rows: any[], ownerUserId: string, deviceId: string): CardDraftRecord[] {
  const best = new Map<string, { row: any; mine: boolean }>();
  for (const row of rows) {
    const cardType = String(row.cardType);
    const cardId = String(row.cardId);
    const id = String(row.id);
    const mine = id === cardDraftId({ ownerUserId, deviceId, cardType, cardId });
    const legacy = isLegacySharedDraftId(id);
    if (!mine && !legacy) continue;
    const key = `${cardType}|${cardId}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, { row, mine });
      continue;
    }
    if (mine && !prev.mine) best.set(key, { row, mine });
  }
  return [...best.values()]
    .map((entry) => entry.row)
    .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
    .map(mapRow);
}

/**
 * Upsert a working snapshot for (machine, cardType, cardId). One draft per card per machine.
 *
 * БАЗУ (`last_server_seq`) снимаем: правка черновика — это НОВАЯ версия строки, а
 * не продолжение той, что клиент видел. Пока база жила, каждая правка уходила в
 * отказ «серверная копия новее» (база клиента протухала: сервер двигал номер
 * строки при подписи журнала, ДО сверки конфликта) — правка терялась, а съём
 * черновика не доезжал до сервера никогда (промт КАРМАНА #1080).
 *
 * Черновик принадлежит МАШИНЕ (uuid v5 = машина + карточка), поэтому второй
 * писатель той же строки невозможен: общие старые черновики (uuid v4) в push не
 * идут вовсе (`sync/legacySharedDraftPolicy.ts`). Значит, решает сервер — по
 * времени правки и правилу тумстоунов (`shared/src/domain/cardDraftSyncRules.ts`).
 */
export async function saveCardDraft(
  db: BetterSQLite3Database,
  args: SaveArgs,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false as const, error: 'auth required' };
    if (!args.cardType?.trim() || !args.cardId?.trim()) return { ok: false as const, error: 'cardType/cardId required' };
    const ts = nowMs();
    const kind = args.kind === 'explicit' ? 'explicit' : 'recovery';
    const deviceId = await machineId(db);
    const id = cardDraftId({ ownerUserId: me.id, deviceId, cardType: args.cardType, cardId: args.cardId });
    const existing = await db.select().from(cardDrafts).where(eq(cardDrafts.id, id)).limit(1);
    if (existing[0]) {
      await db
        .update(cardDrafts)
        .set({
          kind,
          title: args.title ?? null,
          payloadJson: args.payloadJson ?? null,
          baseUpdatedAt: args.baseUpdatedAt ?? null,
          updatedAt: ts,
          deletedAt: null,
          lastServerSeq: null,
          syncStatus: 'pending',
        })
        .where(eq(cardDrafts.id, id));
      return { ok: true as const, id };
    }
    await db.insert(cardDrafts).values({
      id,
      ownerUserId: me.id,
      cardType: args.cardType,
      cardId: args.cardId,
      kind,
      title: args.title ?? null,
      payloadJson: args.payloadJson ?? null,
      baseUpdatedAt: args.baseUpdatedAt ?? null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      lastServerSeq: null,
      syncStatus: 'pending',
    });
    return { ok: true as const, id };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/** Live drafts of THIS machine for the current operator, newest first (recovery panel on startup). */
export async function listCardDrafts(
  db: BetterSQLite3Database,
): Promise<{ ok: true; drafts: CardDraftRecord[] } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false as const, error: 'auth required' };
    const deviceId = await machineId(db);
    const rows = await db
      .select()
      .from(cardDrafts)
      .where(and(eq(cardDrafts.ownerUserId, me.id), isNull(cardDrafts.deletedAt)))
      .orderBy(desc(cardDrafts.updatedAt))
      .limit(5000);
    return { ok: true as const, drafts: pickVisibleDrafts(rows, me.id, deviceId) };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/** The draft of THIS machine for one card, if any (checked when opening a card). */
export async function getCardDraft(
  db: BetterSQLite3Database,
  args: { cardType: string; cardId: string },
): Promise<{ ok: true; draft: CardDraftRecord | null } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false as const, error: 'auth required' };
    const deviceId = await machineId(db);
    const rows = await db
      .select()
      .from(cardDrafts)
      .where(
        and(
          eq(cardDrafts.ownerUserId, me.id),
          eq(cardDrafts.cardType, String(args.cardType)),
          eq(cardDrafts.cardId, String(args.cardId)),
          isNull(cardDrafts.deletedAt),
        ),
      )
      .limit(50);
    const visible = pickVisibleDrafts(rows, me.id, deviceId);
    return { ok: true as const, draft: visible[0] ?? null };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}

/**
 * Soft-delete a draft (commit to the document store, or operator discard). Syncs the removal.
 *
 * Чужую машинную строку не трогаем: сброс черновика на одной машине не должен
 * стирать работу на другой.
 */
export async function clearCardDraft(
  db: BetterSQLite3Database,
  args: { id?: string; cardType?: string; cardId?: string },
): Promise<{ ok: true; cleared: number } | { ok: false; error: string }> {
  try {
    const me = await currentUser(db);
    if (!me) return { ok: false as const, error: 'auth required' };
    const ts = nowMs();
    const deviceId = await machineId(db);
    const owned = and(eq(cardDrafts.ownerUserId, me.id), isNull(cardDrafts.deletedAt));
    const candidates = args.id
      ? await db.select().from(cardDrafts).where(and(owned, eq(cardDrafts.id, String(args.id)))).limit(50)
      : await db
          .select()
          .from(cardDrafts)
          .where(
            and(
              owned,
              eq(cardDrafts.cardType, String(args.cardType ?? '')),
              eq(cardDrafts.cardId, String(args.cardId ?? '')),
            ),
          )
          .limit(50);
    const targets = candidates.filter((row: any) => {
      const id = String(row.id);
      const mine = id === cardDraftId({ ownerUserId: me.id, deviceId, cardType: String(row.cardType), cardId: String(row.cardId) });
      return mine || isLegacySharedDraftId(id);
    });
    if (targets.length === 0) return { ok: true as const, cleared: 0 };
    for (const t of targets) {
      // БАЗУ снимаем и здесь: съём — это новая версия строки (тумстоун), а не
      // продолжение той, что клиент видел. Иначе сервер отвергал бы съём как
      // «серверная копия новее», и черновик жил бы на сервере вечно
      // (промт КАРМАНА #1080: съём не доезжал, черновик висел в панели).
      await db
        .update(cardDrafts)
        .set({ deletedAt: ts, updatedAt: ts, lastServerSeq: null, syncStatus: 'pending' })
        .where(eq(cardDrafts.id, String((t as any).id)));
    }
    return { ok: true as const, cleared: targets.length };
  } catch (e) {
    return { ok: false as const, error: String(e) };
  }
}
