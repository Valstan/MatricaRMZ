import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { mergeUserUiProfiles, sanitizeUiControlSettings, sanitizeUserUiProfile, type UserUiProfile } from '@matricarmz/shared';
import { isServerOnlyAttrCode } from '@matricarmz/shared';

import { db } from '../database/db.js';
import { attributeDefs, attributeValues, entities, entityTypes, refreshTokens, userCredentials, userSectionAccess, userSettings, users } from '../database/schema.js';
import {
  SyncTableName,
  attributeDefRowSchema,
  attributeValueRowSchema,
  entityRowSchema,
  isOperatorRole,
  parseSectionMembership,
  seedMembershipForRole,
  serializeSectionMembership,
  type SystemRole,
} from '@matricarmz/shared';
import { getStrictEmployee, getStrictEmployeesByIds } from './employeeStrictReadService.js';

type NormalizedRole = SystemRole;
import { recordSyncChanges } from './sync/syncChangeService.js';
import { planSectionAccessWrites, type SectionAccessRow } from './sectionAccessPlan.js';

const SUPERADMIN_LOGIN = 'valstan';

const AUTH_CODES = {
  login: 'login',
  passwordHash: 'password_hash',
  systemRole: 'system_role',
  accessEnabled: 'access_enabled',
  fullName: 'full_name',
  chatDisplayName: 'chat_display_name',
  telegramLogin: 'telegram_login',
  maxLogin: 'max_login',
  loggingEnabled: 'logging_enabled',
  loggingMode: 'logging_mode',
  uiSettingsJson: 'ui_settings_json',
  uiProfileJson: 'ui_profile_json',
  deleteRequestedAt: 'delete_requested_at',
  deleteRequestedById: 'delete_requested_by_id',
  deleteRequestedByUsername: 'delete_requested_by_username',
} as const;

function nowMs() {
  return Date.now();
}

function normalizeOpFromDeletedAt(deletedAt: number | null | undefined) {
  return deletedAt ? 'delete' : 'upsert';
}

function entityPayload(row: {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    type_id: String(row.typeId),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

function attributeDefPayload(row: {
  id: string;
  entityTypeId: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    entity_type_id: String(row.entityTypeId),
    code: String(row.code),
    name: String(row.name),
    data_type: String(row.dataType),
    is_required: Boolean(row.isRequired),
    sort_order: Number(row.sortOrder ?? 0),
    meta_json: row.metaJson == null ? null : String(row.metaJson),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

function attributeValuePayload(row: {
  id: string;
  entityId: string;
  attributeDefId: string;
  valueJson: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
}) {
  return {
    id: String(row.id),
    entity_id: String(row.entityId),
    attribute_def_id: String(row.attributeDefId),
    value_json: row.valueJson == null ? null : String(row.valueJson),
    created_at: Number(row.createdAt),
    updated_at: Number(row.updatedAt),
    deleted_at: row.deletedAt == null ? null : Number(row.deletedAt),
    sync_status: String(row.syncStatus ?? 'synced'),
  };
}

async function insertChange(tableName: SyncTableName, rowId: string, payload: unknown) {
  if (tableName === SyncTableName.AttributeDefs && !attributeDefRowSchema.safeParse(payload).success) {
    throw new Error(`sync_invalid_row: ${SyncTableName.AttributeDefs}`);
  }
  if (tableName === SyncTableName.Entities && !entityRowSchema.safeParse(payload).success) {
    throw new Error(`sync_invalid_row: ${SyncTableName.Entities}`);
  }
  if (tableName === SyncTableName.AttributeValues && !attributeValueRowSchema.safeParse(payload).success) {
    throw new Error(`sync_invalid_row: ${SyncTableName.AttributeValues}`);
  }
  await recordSyncChanges(
    { id: 'system', username: 'system', role: 'system' },
    [
      {
        tableName,
        rowId,
        op: normalizeOpFromDeletedAt((payload as any)?.deleted_at ?? null),
        payload: payload as Record<string, unknown>,
        ts: Number((payload as any)?.updated_at ?? Date.now()),
      },
    ],
  );
}

function safeJsonParse(value: string | null): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function isServerOnly(metaJson: string | null): boolean {
  if (!metaJson) return false;
  try {
    const json = JSON.parse(metaJson);
    return json?.serverOnly === true;
  } catch {
    return false;
  }
}

function normalizeLogin(login: string) {
  return String(login ?? '').trim().toLowerCase();
}

async function getEntityTypeIdByCode(code: string) {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, code), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function getAttributeDefId(entityTypeId: string, code: string) {
  const rows = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, entityTypeId as any), eq(attributeDefs.code, code), isNull(attributeDefs.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

async function ensureSectionEntity(sectionNameRaw: string): Promise<string | null> {
  const sectionName = String(sectionNameRaw ?? '').trim();
  if (!sectionName) return null;

  const sectionTypeId = await getEntityTypeIdByCode('section');
  if (!sectionTypeId) return null;
  const nameDefId = await getAttributeDefId(sectionTypeId, 'name');
  if (!nameDefId) return null;

  const existing = await db
    .select({ id: entities.id })
    .from(entities)
    .innerJoin(attributeValues, eq(attributeValues.entityId, entities.id))
    .where(
      and(
        eq(entities.typeId, sectionTypeId as any),
        isNull(entities.deletedAt),
        eq(attributeValues.attributeDefId, nameDefId as any),
        eq(attributeValues.valueJson, JSON.stringify(sectionName)),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(1);

  if (existing[0]?.id) return String(existing[0].id);

  const ts = nowMs();
  const id = randomUUID();
  await db.insert(entities).values({
    id,
    typeId: sectionTypeId,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  await insertChange(
    SyncTableName.Entities,
    id,
    entityPayload({
      id,
      typeId: sectionTypeId,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    }),
  );
  const attrId = randomUUID();
  await db.insert(attributeValues).values({
    id: attrId,
    entityId: id as any,
    attributeDefId: nameDefId as any,
    valueJson: JSON.stringify(sectionName),
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    syncStatus: 'synced',
  });
  await insertChange(
    SyncTableName.AttributeValues,
    attrId,
    attributeValuePayload({
      id: attrId,
      entityId: id,
      attributeDefId: nameDefId,
      valueJson: JSON.stringify(sectionName),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    }),
  );
  return id;
}

export function normalizeRole(
  login: string,
  systemRole: string | null | undefined,
): NormalizedRole {
  const l = normalizeLogin(login);
  if (l === SUPERADMIN_LOGIN) return 'superadmin';
  const r = String(systemRole ?? '').toLowerCase();
  if (r === 'superadmin') return 'superadmin';
  if (r === 'admin') return 'admin';
  if (r === 'pending') return 'pending';
  if (r === 'employee') return 'employee';
  // RBAC #474 operator work-area roles — keep the stored key (without this they
  // would collapse to 'user' and the new presets would never take effect).
  if (isOperatorRole(r)) return r as NormalizedRole;
  // Deliberately-assigned legacy full-access tier (approve-flow default; the
  // only role a non-superadmin admin may propose). Kept until the owner
  // retires it from the catalog.
  if (r === 'user') return 'user';
  // H7 step (в) — fail-closed default: an unknown/typo/empty role must never
  // silently grant the legacy full-access tier; it resolves to no-access
  // 'employee' instead (security-hardening-2026-06).
  return 'employee';
}

export async function getEmployeeTypeId() {
  const rows = await db
    .select({ id: entityTypes.id })
    .from(entityTypes)
    .where(and(eq(entityTypes.code, 'employee'), isNull(entityTypes.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

export async function createEmployeeEntity(employeeId: string, ts?: number) {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };
  const createdAt = typeof ts === 'number' ? ts : nowMs();
  await db
    .insert(entities)
    .values({
      id: employeeId,
      typeId: employeeTypeId,
      createdAt,
      updatedAt: createdAt,
      deletedAt: null,
      syncStatus: 'synced',
    })
    .onConflictDoNothing();

  const row = await db.select().from(entities).where(eq(entities.id, employeeId as any)).limit(1);
  if (row[0]) {
    await insertChange(SyncTableName.Entities, String(row[0].id), entityPayload(row[0] as any));
  }
  return { ok: true as const, employeeTypeId };
}

/**
 * Публикуется ли значение атрибута снапшотом сотрудников (то есть уедет ли оно
 * всем клиентам парка).
 *
 * Определение под управлением сервера отсекается по коду И по флагу: одного флага
 * мало (его можно было снять извне), а одного кода мало (определение можно было
 * переименовать). Двойная проверка закрывает оба пути. (аудит 2026-11-29, F-B01)
 */
export function isPublishableEmployeeAttrDef(def: { code?: string | null; metaJson?: string | null }): boolean {
  return !isServerOnly(def.metaJson ?? null) && !isServerOnlyAttrCode(def.code);
}

export async function emitEmployeeSyncSnapshot(employeeId: string) {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };

  const entityRow = await db.select().from(entities).where(eq(entities.id, employeeId as any)).limit(1);
  if (entityRow[0]) {
    await insertChange(SyncTableName.Entities, String(entityRow[0].id), entityPayload(entityRow[0] as any));
  }

  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code, metaJson: attributeDefs.metaJson })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, employeeTypeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  // Снапшот публикует значения атрибутов ВСЕМ клиентам парка, поэтому определение
  // под управлением сервера отсекается по коду И по флагу: одного флага мало (его
  // можно было снять извне), а одного кода мало (определение можно было переименовать).
  // Двойная проверка закрывает оба пути. (аудит 2026-11-29, F-B01)
  const defIds = defs.filter((d) => isPublishableEmployeeAttrDef(d)).map((d) => String(d.id));
  if (defIds.length === 0) return { ok: true as const };

  const values = await db
    .select()
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, employeeId as any), inArray(attributeValues.attributeDefId, defIds as any)))
    .limit(50_000);
  for (const v of values as any[]) {
    await insertChange(SyncTableName.AttributeValues, String(v.id), attributeValuePayload(v));
  }
  return { ok: true as const };
}

export async function emitEmployeesSyncSnapshotAll(opts?: { batchSize?: number }) {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };

  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.typeId, employeeTypeId as any), isNull(entities.deletedAt)))
    .limit(50_000);
  const ids = rows.map((r) => String(r.id));
  if (ids.length === 0) return { ok: true as const, count: 0, failed: 0 };

  const batchSize = Math.max(1, Number(opts?.batchSize ?? 200));
  let count = 0;
  let failed = 0;
  for (let i = 0; i < ids.length; i += batchSize) {
    const chunk = ids.slice(i, i + batchSize);
    for (const id of chunk) {
      try {
        const r = await emitEmployeeSyncSnapshot(id);
        if (r.ok) count += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
  }
  return { ok: true as const, count, failed };
}

export async function ensureEmployeeAuthDefs() {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };

  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, employeeTypeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const byCode: Record<string, string> = {};
  for (const d of defs as any[]) byCode[String(d.code)] = String(d.id);

  const ts = nowMs();
  const ensure = async (code: string, name: string, dataType: string) => {
    if (byCode[code]) return byCode[code];
    const id = randomUUID();
    await db.insert(attributeDefs).values({
      id,
      entityTypeId: employeeTypeId,
      code,
      name,
      dataType,
      isRequired: false,
      sortOrder: 9900,
      metaJson: JSON.stringify({ serverOnly: true }),
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
    await insertChange(
      SyncTableName.AttributeDefs,
      id,
      attributeDefPayload({
        id,
        entityTypeId: employeeTypeId,
        code,
        name,
        dataType,
        isRequired: false,
        sortOrder: 9900,
        metaJson: JSON.stringify({ serverOnly: true }),
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
      }),
    );
    byCode[code] = id;
    return id;
  };

  await ensure(AUTH_CODES.login, 'Логин', 'text');
  await ensure(AUTH_CODES.passwordHash, 'Пароль (хэш)', 'text');
  await ensure(AUTH_CODES.systemRole, 'Системная роль', 'text');
  await ensure(AUTH_CODES.accessEnabled, 'Доступ разрешен', 'boolean');
  await ensure(AUTH_CODES.chatDisplayName, 'Имя в чате', 'text');
  await ensure(AUTH_CODES.loggingEnabled, 'Логи включены (сервер)', 'boolean');
  await ensure(AUTH_CODES.loggingMode, 'Режим логирования (сервер)', 'text');
  await ensure(AUTH_CODES.uiSettingsJson, 'UI настройки пользователя (сервер)', 'text');
  await ensure(AUTH_CODES.uiProfileJson, 'Workspace-профиль пользователя (сервер)', 'text');
  await ensure(AUTH_CODES.deleteRequestedAt, 'Удаление: запрошено (дата)', 'number');
  await ensure(AUTH_CODES.deleteRequestedById, 'Удаление: инициатор (id)', 'text');
  await ensure(AUTH_CODES.deleteRequestedByUsername, 'Удаление: инициатор (логин)', 'text');

  return { ok: true as const, employeeTypeId, defs: byCode };
}

async function ensureEmployeeProfileDefs() {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };

  const defs = await db
    .select({ id: attributeDefs.id, code: attributeDefs.code })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, employeeTypeId), isNull(attributeDefs.deletedAt)))
    .limit(5000);
  const byCode: Record<string, string> = {};
  for (const d of defs as any[]) byCode[String(d.code)] = String(d.id);

  const ts = nowMs();
  const ensure = async (code: string, name: string, dataType: string) => {
    if (byCode[code]) return byCode[code];
    const id = randomUUID();
    await db.insert(attributeDefs).values({
      id,
      entityTypeId: employeeTypeId,
      code,
      name,
      dataType,
      isRequired: false,
      sortOrder: 9850,
      metaJson: null,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
    await insertChange(
      SyncTableName.AttributeDefs,
      id,
      attributeDefPayload({
        id,
        entityTypeId: employeeTypeId,
        code,
        name,
        dataType,
        isRequired: false,
        sortOrder: 9850,
        metaJson: null,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        syncStatus: 'synced',
      }),
    );
    byCode[code] = id;
    return id;
  };

  await ensure(AUTH_CODES.telegramLogin, 'Telegram логин', 'text');
  await ensure(AUTH_CODES.maxLogin, 'MAX логин', 'text');

  return { ok: true as const, employeeTypeId, defs: byCode };
}

export async function getEmployeeAuthDefIds() {
  const ensured = await ensureEmployeeAuthDefs();
  if (!ensured.ok) return null;
  const loginDefId = ensured.defs[AUTH_CODES.login];
  const passwordDefId = ensured.defs[AUTH_CODES.passwordHash];
  const roleDefId = ensured.defs[AUTH_CODES.systemRole];
  const accessDefId = ensured.defs[AUTH_CODES.accessEnabled];
  const deleteRequestedAtDefId = ensured.defs[AUTH_CODES.deleteRequestedAt];
  const deleteRequestedByIdDefId = ensured.defs[AUTH_CODES.deleteRequestedById];
  const deleteRequestedByUsernameDefId = ensured.defs[AUTH_CODES.deleteRequestedByUsername];
  if (!loginDefId || !passwordDefId || !roleDefId || !accessDefId) return null;
  return {
    employeeTypeId: ensured.employeeTypeId,
    loginDefId,
    passwordDefId,
    roleDefId,
    accessDefId,
    deleteRequestedAtDefId,
    deleteRequestedByIdDefId,
    deleteRequestedByUsernameDefId,
  };
}

async function getEmployeeMessengerDefIds() {
  const ensured = await ensureEmployeeProfileDefs();
  if (!ensured.ok) return null;
  const telegramLoginDefId = ensured.defs[AUTH_CODES.telegramLogin];
  const maxLoginDefId = ensured.defs[AUTH_CODES.maxLogin];
  if (!telegramLoginDefId || !maxLoginDefId) return null;
  return { telegramLoginDefId, maxLoginDefId };
}

export async function getEmployeeFullNameDefId() {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return null;
  const rows = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, employeeTypeId), eq(attributeDefs.code, AUTH_CODES.fullName), isNull(attributeDefs.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

export async function getEmployeeChatDisplayNameDefId() {
  await ensureEmployeeAuthDefs().catch(() => null);
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return null;
  const rows = await db
    .select({ id: attributeDefs.id })
    .from(attributeDefs)
    .where(and(eq(attributeDefs.entityTypeId, employeeTypeId), eq(attributeDefs.code, AUTH_CODES.chatDisplayName), isNull(attributeDefs.deletedAt)))
    .limit(1);
  return rows[0]?.id ? String(rows[0].id) : null;
}

/**
 * B3/R4a: настройки читаются из `user_settings`.
 *
 * Строку наполняет `rebuild_user` (0088) из тех же четырёх EAV-кодов, поэтому
 * сегодня источники совпадают, а после cutover (R4b) совпадать перестанут — и
 * тогда продукт, оставшийся на EAV, откатил бы человеку Верстак на день
 * заморозки. Хуже того, `setEmployeeUiProfile` берёт из этого чтения базу
 * per-key LWW-мерджа: протухшая база начала бы затирать свежие секции.
 *
 * Фолбэка на EAV здесь СОЗНАТЕЛЬНО нет. Отсутствие строки при живом EAV
 * означает отказ зеркала, а он и так виден: `mirror_note_failure` пишет его в
 * `users_mirror_failures` (0087), и `users:parity` краснеет на непустой
 * таблице. Тихий фолбэк спрятал бы ровно то, что 0087 заводился показывать.
 * Поэтому пустой `users_mirror_failures` — предусловие выката этого релиза.
 */
async function readUserSettings(employeeId: string) {
  const rows = await db
    .select({
      uiSettings: userSettings.uiSettings,
      uiProfile: userSettings.uiProfile,
      loggingEnabled: userSettings.loggingEnabled,
      loggingMode: userSettings.loggingMode,
    })
    .from(userSettings)
    .where(eq(userSettings.userId, employeeId as any))
    .limit(1);
  return rows[0] ?? null;
}

export async function getEmployeeLoggingSettings(employeeId: string) {
  const row = await readUserSettings(employeeId);
  const loggingEnabled = row?.loggingEnabled === true;
  const rawMode = String(row?.loggingMode ?? '').trim().toLowerCase();
  const loggingMode = rawMode === 'dev' ? 'dev' : 'prod';
  return { loggingEnabled, loggingMode };
}

export async function setEmployeeLoggingSettings(
  employeeId: string,
  args: { loggingEnabled?: boolean | null; loggingMode?: 'dev' | 'prod' | null },
) {
  // B3/R4b: пишем в `user_settings` (шестой писатель той же строки).
  if (!(await usersRowExists(employeeId))) {
    return { ok: false as const, error: 'учётной записи нет — настройки хранить негде' };
  }
  const patch: { loggingEnabled?: boolean | null; loggingMode?: string | null } = {};
  if (args.loggingEnabled !== undefined) patch.loggingEnabled = args.loggingEnabled === true;
  if (args.loggingMode !== undefined) patch.loggingMode = args.loggingMode === 'dev' ? 'dev' : 'prod';
  if (Object.keys(patch).length > 0) await writeUserSettings(employeeId, patch);
  return { ok: true as const };
}

export async function getEmployeeUiSettings(employeeId: string): Promise<string | null> {
  const row = await readUserSettings(employeeId);
  if (row?.uiSettings == null) return null;
  try {
    return JSON.stringify(sanitizeUiControlSettings(row.uiSettings));
  } catch {
    return null;
  }
}

export async function getEmployeeUiProfile(employeeId: string): Promise<UserUiProfile | null> {
  const row = await readUserSettings(employeeId);
  if (row?.uiProfile == null) return null;
  try {
    const profile = sanitizeUserUiProfile(row.uiProfile);
    return profile.updatedAt > 0 ? profile : null;
  } catch {
    return null;
  }
}

/** База LWW-мерджа профиля — из strict (`user_settings`), куда пишет `setEmployeeUiProfile`. */
async function readCanonUiProfile(employeeId: string): Promise<UserUiProfile | null> {
  const row = await readUserSettings(employeeId);
  if (row?.uiProfile == null) return null;
  try {
    const profile = sanitizeUserUiProfile(row.uiProfile);
    return profile.updatedAt > 0 ? profile : null;
  } catch {
    return null;
  }
}

export async function setEmployeeUiProfile(employeeId: string, rawProfile: unknown) {
  // B3/R4b: пишем в `user_settings` (вне синка — гард не нужен, только гигиена
  // бампов: identical content — пропуск записи). База мерджа — оттуда же.
  if (!(await usersRowExists(employeeId))) {
    return { ok: false as const, error: 'учётной записи нет — профиль хранить негде' };
  }
  const incoming = sanitizeUserUiProfile(rawProfile);
  if (!(incoming.updatedAt > 0)) return { ok: false as const, error: 'updatedAt обязателен' };
  // Merge с per-key LWW (v3.5.0): секция применяется, только если её штамп не
  // старше сохранённого; отсутствующие в PATCH секции не трогаются. Раньше PATCH
  // заменял профиль целиком — клиент, пушащий 4 ключа из 5, молча стирал пятый
  // (aiChatTemplates), а пуш пустого снапшота после неудачного GET стирал пины.
  const existing = await readCanonUiProfile(employeeId);
  const { profile, stale } = mergeUserUiProfiles(existing, rawProfile);
  const cur = await readUserSettings(employeeId);
  if (JSON.stringify(cur?.uiProfile ?? null) !== JSON.stringify(profile)) {
    await writeUserSettings(employeeId, { uiProfile: profile });
  }
  return { ok: true as const, profile, stale };
}

export async function setEmployeeUiSettings(employeeId: string, rawSettings: unknown) {
  if (!(await usersRowExists(employeeId))) {
    return { ok: false as const, error: 'учётной записи нет — настройки хранить негде' };
  }
  const safeSettings = sanitizeUiControlSettings(rawSettings);
  const safeJson = JSON.stringify(safeSettings);
  const cur = await readUserSettings(employeeId);
  if (JSON.stringify(cur?.uiSettings ?? null) !== safeJson) {
    await writeUserSettings(employeeId, { uiSettings: safeSettings });
  }
  return { ok: true as const, uiSettingsJson: safeJson };
}

/** Точечная запись `user_settings`: только изменённые колонки, без холостых бампов. */
async function writeUserSettings(
  employeeId: string,
  patch: { uiSettings?: unknown; uiProfile?: unknown; loggingEnabled?: boolean | null; loggingMode?: string | null },
): Promise<void> {
  const ts = nowMs();
  const cur = await readUserSettings(employeeId);
  const next = {
    uiSettings: patch.uiSettings !== undefined ? (patch.uiSettings as any) : (cur?.uiSettings ?? null),
    uiProfile: patch.uiProfile !== undefined ? (patch.uiProfile as any) : (cur?.uiProfile ?? null),
    loggingEnabled: patch.loggingEnabled !== undefined ? (patch.loggingEnabled as any) : (cur?.loggingEnabled ?? null),
    loggingMode: patch.loggingMode !== undefined ? (patch.loggingMode as any) : (cur?.loggingMode ?? null),
  };
  if (!cur) {
    await db.insert(userSettings).values({
      userId: employeeId as any,
      ...next,
      createdAt: ts,
      updatedAt: ts,
    });
    return;
  }
  if (
    JSON.stringify(cur.uiSettings ?? null) === JSON.stringify(next.uiSettings ?? null) &&
    JSON.stringify(cur.uiProfile ?? null) === JSON.stringify(next.uiProfile ?? null) &&
    (cur.loggingEnabled ?? null) === (next.loggingEnabled ?? null) &&
    (cur.loggingMode ?? null) === (next.loggingMode ?? null)
  ) {
    return;
  }
  await db
    .update(userSettings)
    .set({ ...next, updatedAt: ts })
    .where(eq(userSettings.userId, employeeId as any));
}

async function getEmployeeAttrDefId(code: string) {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return null;
  return getAttributeDefId(employeeTypeId, code);
}

/**
 * B3/R4a: auth-поля списка читаются из строгих таблиц, EAV остаётся только под
 * профильным хвостом и под СЫРЫМ значением роли.
 *
 * Почему переезд обязателен раньше cutover'а. От этого списка кормятся ростер
 * чата и заметок, подсказка логинов, админский список, отчёт о доступах и
 * выбор получателей telegram-уведомлений. Пока писатель пишет в EAV, разницы
 * нет; в тот момент, когда писатель уйдёт в strict (R4b), список остался бы
 * снимком на день заморозки: заведённый после cutover сотрудник не появился бы
 * в ростере чата НИКОГДА, а отозванный — продолжил бы получать тела чужих
 * сообщений во внешний канал. Здесь это чинится заранее и без риска: сегодня
 * strict равен EAV (зеркало держат триггеры 0086, сверяет `users:parity`),
 * поэтому правка не меняет ни одного ответа, а после cutover остаётся верной.
 *
 * `systemRoleRaw` — сознательное исключение. Ведро аномалий roleReport отличает
 * «атрибута роли нет» от «сознательно назначен employee», а `users.system_role`
 * этой разницы не хранит: он NOT NULL и с CHECK по каталогу, то есть ни пустой
 * строки, ни опечатки в нём быть не может. Поэтому канон отдаётся в
 * `systemRole`, а сырое значение — отдельным полем, и ведро продолжает считать
 * ровно то, что считало.
 */
export async function listEmployeesAuth() {
  const defs = await getEmployeeAuthDefIds();
  if (!defs) return { ok: false as const, error: 'тип сотрудника не найден' };
  const fullNameDefId = await getEmployeeFullNameDefId();
  const chatDisplayDefId = await getEmployeeChatDisplayNameDefId();
  const messengerDefs = await getEmployeeMessengerDefIds();

  const rows = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.typeId, defs.employeeTypeId), isNull(entities.deletedAt)))
    .limit(20_000);

  const ids = rows.map((r) => String(r.id));
  if (ids.length === 0) return { ok: true as const, rows: [] };

  const positionDefId = await getEmployeeAttrDefId('role');
  // B6.1b-3: HR-поля (ФИО, должность, мессенджеры) — из строгой employees; в EAV остаются
  // СЫРАЯ роль (system_role) и chat_display_name (настройки) — для всех карточек, и HR-хвост
  // только для id без строки в строгой таблице (переходный фолбэк).
  const strict = await getStrictEmployeesByIds(ids);
  const missingIds = strict ? ids.filter((id) => !strict.has(String(id))) : ids;
  const authDefIds = [defs.roleDefId, chatDisplayDefId].filter(Boolean) as string[];
  const hrDefIds = [fullNameDefId, positionDefId, messengerDefs?.telegramLoginDefId, messengerDefs?.maxLoginDefId].filter(Boolean) as string[];
  const selectValues = (entityIds: string[], attributeDefIds: string[]) =>
    db
      .select({ entityId: attributeValues.entityId, attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
      .from(attributeValues)
      .where(
        and(
          inArray(attributeValues.entityId, entityIds as any),
          inArray(attributeValues.attributeDefId, attributeDefIds as any),
          isNull(attributeValues.deletedAt),
        ),
      )
      .limit(200_000);
  const [authVals, hrVals] = await Promise.all([
    authDefIds.length > 0 ? selectValues(ids, authDefIds) : Promise.resolve([]),
    missingIds.length > 0 && hrDefIds.length > 0 ? selectValues(missingIds, hrDefIds) : Promise.resolve([]),
  ]);
  const vals = [...authVals, ...hrVals];

  // Аккаунты. Карточка без аккаунта — легальное состояние (сотрудник без
  // доступа в программу), поэтому список ведут КАРТОЧКИ, а строки users
  // подклеиваются. Наличие строки user_credentials и есть `hasPassword`:
  // password_hash там NOT NULL и с CHECK на непустоту (0086).
  const accountRows = await db
    .select({
      id: users.id,
      login: users.login,
      systemRole: users.systemRole,
      accessEnabled: users.accessEnabled,
      deleteRequestedAt: users.deleteRequestedAt,
      deleteRequestedBy: users.deleteRequestedBy,
      credentialsUserId: userCredentials.userId,
    })
    .from(users)
    .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
    .where(and(inArray(users.id, ids as any), isNull(users.deletedAt)))
    .limit(20_000);
  const accountById = new Map<string, (typeof accountRows)[number]>();
  for (const a of accountRows) accountById.set(String(a.id), a);

  // Имя инициатора удаления резолвится из `users.delete_requested_by`, а не из
  // денормализованной копии `delete_requested_by_username` в EAV: копия жила
  // ради join'а по EAV и после cutover разъехалась бы с датой (дата из strict,
  // имя из замороженного EAV). Отозванные инициаторы тоже нужны — фильтра по
  // deleted_at здесь нет, иначе у заявки пропало бы имя вместе с увольнением.
  const initiatorIds = Array.from(
    new Set(accountRows.map((a) => (a.deleteRequestedBy ? String(a.deleteRequestedBy) : '')).filter(Boolean)),
  );
  const initiatorLogin = new Map<string, string>();
  if (initiatorIds.length > 0) {
    const initiators = await db
      .select({ id: users.id, login: users.login })
      .from(users)
      .where(inArray(users.id, initiatorIds as any));
    for (const i of initiators) initiatorLogin.set(String(i.id), String(i.login ?? '').trim());
  }

  const byEntity: Record<string, Record<string, unknown>> = {};
  for (const v of vals as any[]) {
    const entityId = String(v.entityId);
    const defId = String(v.attributeDefId);
    if (!byEntity[entityId]) byEntity[entityId] = {};
    byEntity[entityId][defId] = safeJsonParse(v.valueJson ? String(v.valueJson) : null);
  }

  return {
    ok: true as const,
    rows: ids.map((id) => {
      const rec = byEntity[id] ?? {};
      const account = accountById.get(id);
      const login = String(account?.login ?? '').trim();
      // Fail-closed: у карточки без аккаунта роли нет вовсе, и '' — не
      // 'employee' — оставляет normalizeRole без доступа.
      const systemRole = String(account?.systemRole ?? '').trim().toLowerCase();
      // Сырое значение из EAV: ведро аномалий roleReport отличает по нему
      // «атрибута нет» от «сознательно employee» и видит опечатки, которых
      // CHECK строгой таблицы существовать не позволяет.
      const systemRoleRaw = String(rec[defs.roleDefId] ?? '').trim().toLowerCase();
      const accessEnabled = account?.accessEnabled === true;
      const strictRow = strict?.get(id) ?? null;
      const fullName = strictRow ? String(strictRow.fullName ?? '').trim() : fullNameDefId ? String(rec[fullNameDefId] ?? '').trim() : '';
      const position = strictRow ? String(strictRow.role ?? '').trim() : positionDefId ? String(rec[positionDefId] ?? '').trim() : '';
      const chatDisplayName = chatDisplayDefId ? String(rec[chatDisplayDefId] ?? '').trim() : '';
      const telegramLogin = strictRow
        ? String(strictRow.telegramLogin ?? '').trim()
        : messengerDefs?.telegramLoginDefId
          ? String(rec[messengerDefs.telegramLoginDefId] ?? '').trim()
          : '';
      const maxLogin = strictRow
        ? String(strictRow.maxLogin ?? '').trim()
        : messengerDefs?.maxLoginDefId
          ? String(rec[messengerDefs.maxLoginDefId] ?? '').trim()
          : '';
      const deleteRequestedAt = account?.deleteRequestedAt == null ? null : Number(account.deleteRequestedAt);
      const deleteRequestedById = account?.deleteRequestedBy ? String(account.deleteRequestedBy) : '';
      const deleteRequestedByUsername = deleteRequestedById ? (initiatorLogin.get(deleteRequestedById) ?? '') : '';
      return {
        id,
        login,
        // B3/R2: наружу отдаётся ФАКТ наличия пароля, а не сам хэш. Все три
        // потребителя (auth «есть ли хоть один пароль», chat и notes «этот
        // аккаунт реально заведён») спрашивали ровно это, а получали секрет —
        // и дальше он ехал по коду двадцати вызывающих. Хэш нужен только для
        // сверки пароля, а её делают getEmployeeAuthByLogin/ById, не этот
        // список. Возврат хэша сюда стережёт guard-тест.
        hasPassword: account?.credentialsUserId != null,
        systemRole,
        systemRoleRaw,
        accessEnabled,
        fullName,
        position,
        chatDisplayName,
        telegramLogin,
        maxLogin,
        deleteRequestedAt: Number.isFinite(deleteRequestedAt as number) ? (deleteRequestedAt as number) : null,
        deleteRequestedById: deleteRequestedById || null,
        deleteRequestedByUsername: deleteRequestedByUsername || null,
      };
    }),
  };
}

/**
 * Резолв логинов → ФИО (для показа клиентов программы как «логин + ФИО», а не только имя машины).
 * Ключи результата — логины в нижнем регистре. Логины без ФИО / без employee в результат не попадают.
 */
export async function resolveLoginsToFullNames(logins: Array<string | null | undefined>): Promise<Record<string, string>> {
  const wanted = new Set(
    logins.map((l) => String(l ?? '').trim().toLowerCase()).filter((l) => l.length > 0),
  );
  if (wanted.size === 0) return {};
  const res = await listEmployeesAuth();
  if (!res.ok) return {};
  const map: Record<string, string> = {};
  for (const r of res.rows) {
    const key = String(r.login ?? '').trim().toLowerCase();
    const fullName = String(r.fullName ?? '').trim();
    if (key && fullName && wanted.has(key)) map[key] = fullName;
  }
  return map;
}

/**
 * B3/R2: auth-поля читаются из строгих таблиц (users + user_credentials), а не
 * из EAV. Источник правды на этом этапе всё ещё EAV — строгие таблицы держатся
 * триггерами (0086), сверяются гейтом `users:parity`, а отказ пересборки виден
 * в `users_mirror_failures` (0087).
 *
 * Профильные поля (`full_name`, денормализованная копия `delete_requested_by_username`)
 * остаются в EAV: по решению схемы B3 п.8 это атрибуты доставки, а не auth, и
 * уезжают в HR-таблицу этапа 3b. Поэтому чтение смешанное — и это временно.
 *
 * ОТОЗВАННЫЕ АККАУНТЫ ТЕПЕРЬ ОТСЕКАЮТСЯ. Прежняя EAV-версия не смотрела на
 * entities.deleted_at вовсе, а `confirmUserDelete` мягко удаляет карточку и НЕ
 * гасит access_enabled — значит удалённый сотрудник продолжал проходить
 * `POST /auth/login` (проверено выполнением на живой базе 2026-08-29: после
 * мягкого удаления getEmployeeAuthByLogin возвращал аккаунт с accessEnabled=true
 * и живым хэшем, а роут логина других проверок не делает). Это чинится здесь
 * само собой: `users.deleted_at IS NULL`. Соседняя listEmployeesAuth удалённых
 * фильтровала всегда — то есть расхождение было недосмотром, а не решением.
 */
export async function getEmployeeAuthById(employeeId: string) {
  const rows = await db
    .select({
      id: users.id,
      login: users.login,
      systemRole: users.systemRole,
      accessEnabled: users.accessEnabled,
      deleteRequestedAt: users.deleteRequestedAt,
      deleteRequestedById: users.deleteRequestedBy,
      passwordHash: userCredentials.passwordHash,
    })
    .from(users)
    .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
    .where(and(eq(users.id, employeeId as any), isNull(users.deletedAt)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  const { fullName } = await readEavProfileTail(employeeId);
  const deleteRequestedByUsername = await resolveInitiatorLogin(row.deleteRequestedById);

  return {
    id: String(row.id),
    login: String(row.login ?? '').trim(),
    passwordHash: String(row.passwordHash ?? '').trim(),
    systemRole: String(row.systemRole ?? '').trim().toLowerCase(),
    accessEnabled: row.accessEnabled === true,
    fullName,
    deleteRequestedAt: row.deleteRequestedAt == null ? null : Number(row.deleteRequestedAt),
    deleteRequestedById: row.deleteRequestedById ? String(row.deleteRequestedById) : null,
    deleteRequestedByUsername,
  };
}

/** Хвост, который ещё живёт в EAV: ФИО (уезжает в HR-таблицу этапа 3b). */
async function readEavProfileTail(employeeId: string): Promise<{ fullName: string }> {
  // B6.1b-3: ФИО — из строгой employees; EAV остаётся фолбэком для карточки без строки.
  const strict = await getStrictEmployee(employeeId);
  if (strict) return { fullName: String(strict.fullName ?? '').trim() };
  const fullNameDefId = await getEmployeeFullNameDefId();
  if (!fullNameDefId) return { fullName: '' };
  const vals = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(
      and(
        eq(attributeValues.entityId, employeeId as any),
        eq(attributeValues.attributeDefId, fullNameDefId as any),
        isNull(attributeValues.deletedAt),
      ),
    )
    .limit(1);
  const raw = vals[0]?.valueJson;
  return { fullName: String(safeJsonParse(raw ? String(raw) : null) ?? '').trim() };
}

/**
 * Логин инициатора заявки на удаление — из строгой таблицы по
 * `users.delete_requested_by`. Денормализованная копия `delete_requested_by_username`
 * в EAV этим и убита: она существовала только ради join'а по EAV, а после
 * cutover пара разъехалась бы (дата из strict, имя из замороженного EAV) —
 * суперадмин утверждал бы удаление, глядя на ложную атрибуцию. Отозванный
 * инициатор тоже должен резолвиться, поэтому фильтра по deleted_at нет.
 */
async function resolveInitiatorLogin(initiatorId: string | null): Promise<string | null> {
  if (!initiatorId) return null;
  const rows = await db
    .select({ login: users.login })
    .from(users)
    .where(eq(users.id, initiatorId as any))
    .limit(1);
  return String(rows[0]?.login ?? '').trim() || null;
}

export async function getEmployeeAuthByLogin(login: string) {
  const normalized = normalizeLogin(login);
  if (!normalized) return null;
  // Логин нормализован в самой схеме (CHECK users_login_normalized_ck), поэтому
  // сравнение прямое. Отозванные отсекаются — см. комментарий выше.
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.login, normalized), isNull(users.deletedAt)))
    .limit(1);
  const id = rows[0]?.id ? String(rows[0].id) : null;
  if (!id) return null;
  return getEmployeeAuthById(id);
}

async function upsertAttrValue(entityId: string, defId: string, value: unknown) {
  const ts = nowMs();
  const payloadJson = value == null ? null : JSON.stringify(value);
  const existing = await db
    .select({ id: attributeValues.id, createdAt: attributeValues.createdAt, deletedAt: attributeValues.deletedAt })
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, entityId as any), eq(attributeValues.attributeDefId, defId as any)))
    .limit(1);
  if (existing[0]) {
    // Строка на пару (entity, attr) одна — уникальный индекс без фильтра по deleted_at.
    // Если она «мёртвая» (tombstone), её надо ВОСКРЕСИТЬ: иначе значение ляжет в
    // мёртвую строку, чтение её не увидит, и атрибут пропадёт молча (промты КАРМАНА
    // #52/#53: «данные одного из аккаунтов пропадают»).
    const reviving = existing[0].deletedAt != null;
    await db
      .update(attributeValues)
      .set({
        valueJson: payloadJson,
        updatedAt: ts,
        syncStatus: 'synced',
        ...(reviving ? { deletedAt: null } : {}),
      })
      .where(eq(attributeValues.id, existing[0].id as any));
  } else {
    await db.insert(attributeValues).values({
      id: randomUUID(),
      entityId: entityId as any,
      attributeDefId: defId as any,
      valueJson: payloadJson,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
      syncStatus: 'synced',
    });
  }
  await db.update(entities).set({ updatedAt: ts, syncStatus: 'synced' }).where(eq(entities.id, entityId as any));

  const attrRow = await db
    .select()
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, entityId as any), eq(attributeValues.attributeDefId, defId as any)))
    .limit(1);
  if (attrRow[0]) {
    await insertChange(SyncTableName.AttributeValues, String(attrRow[0].id), attributeValuePayload(attrRow[0] as any));
  }
  const entityRow = await db.select().from(entities).where(eq(entities.id, entityId as any)).limit(1);
  if (entityRow[0]) {
    await insertChange(SyncTableName.Entities, String(entityRow[0].id), entityPayload(entityRow[0] as any));
  }
}

// ────────────────────────────────────────────────────────────
// B3/R4b — прямые писатели строгих таблиц (cutover с EAV).
//
// Правило инварианта 1 (разбор R4a): прямой писатель несёт WHERE ... IS DISTINCT
// FROM на самой записи. Холостой бамп updated_at без изменения данных иначе терял
// бы строку: паблишер читает её вне транзакции записи, публикует протухшее
// содержимое, apply отбрасывает его как stale — а ack снимает заявку безусловно,
// и строка не уезжает никогда. Триггерный WHEN-гард (0103) закрывает шторм, но не
// это окно: бамп без заявки проходит мимо обоих.
// ────────────────────────────────────────────────────────────

type UsersPatch = {
  login?: string;
  systemRole?: string;
  accessEnabled?: boolean;
  deleteRequestedAt?: number | null;
  deleteRequestedBy?: string | null;
};

/** Нормализация ровно как rebuild_user (0088) и normalizeRole: без дрейфа по построению. */
function strictRoleFor(login: string, rawRole: string | null | undefined): string {
  return normalizeRole(login, rawRole ?? 'employee');
}

function strictDeleteRequest(
  requestedAt: number | null | undefined,
  requestedBy: string | null | undefined,
): { at: number | null; by: string | null } {
  const num = requestedAt == null ? null : Number(requestedAt);
  const at = num != null && Number.isFinite(num) ? num : null;
  // Асимметричный CHECK (как rebuild_user): инициатор без даты невозможен.
  const by = at == null ? null : (requestedBy ?? null);
  return { at, by };
}

async function usersRowExists(employeeId: string): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.id, employeeId as any)).limit(1);
  return rows.length > 0;
}

export async function hasUsersRow(employeeId: string): Promise<boolean> {
  return usersRowExists(employeeId);
}

/**
 * Upsert строки users: вставка для новой учётки, обновление с DISTINCT-гардом для
 * существующей. Возвращает false, если писать нечего (строка уже такая).
 * FK-страховка и асимметричный CHECK — как в rebuild_user: инициатор без своей
 * строки или дата без инициатора не проходят.
 */
async function upsertUsersStrict(
  employeeId: string,
  patch: Required<Pick<UsersPatch, 'login' | 'systemRole' | 'accessEnabled'>> & Pick<UsersPatch, 'deleteRequestedAt' | 'deleteRequestedBy'>,
): Promise<{ ok: true; written: boolean } | { ok: false; error: string }> {
  const ts = nowMs();
  const login = normalizeLogin(patch.login);
  if (!login) return { ok: false, error: 'логин не задан' };
  const role = strictRoleFor(login, patch.systemRole);
  const access = patch.accessEnabled === true;
  const req = strictDeleteRequest(patch.deleteRequestedAt ?? null, patch.deleteRequestedBy ?? null);
  // FK-страховка (как rebuild_user): инициатор без своей строки — в NULL.
  let reqBy: string | null = req.by;
  if (reqBy != null && !(await usersRowExists(reqBy))) reqBy = null;
  const reqAt: number | null = req.at;

  const existing = await db.select().from(users).where(eq(users.id, employeeId as any)).limit(1);
  const cur = existing[0] as typeof users.$inferSelect | undefined;
  if (cur?.deletedAt != null) {
    // Отозванная учётка не воскресает обычной правкой: иначе правка любого поля
    // на старой карточке молча включала бы вход уволенному. Повторное
    // предоставление доступа — осознанным путём (новая карточка / снятие отзыва).
    return { ok: false as const, error: 'учётная запись отозвана' };
  }
  if (!cur) {
    if (await isLoginTaken(login, employeeId)) return { ok: false, error: 'логин занят' };
    await db.insert(users).values({
      id: employeeId as any,
      login,
      systemRole: role as any,
      accessEnabled: access,
      deleteRequestedAt: reqAt,
      deleteRequestedBy: reqBy as any,
      createdAt: ts,
      updatedAt: ts,
      deletedAt: null,
    });
    return { ok: true, written: true };
  }
  if (
    cur.login === login &&
    cur.systemRole === role &&
    cur.accessEnabled === access &&
    (cur.deleteRequestedAt ?? null) === reqAt &&
    (cur.deleteRequestedBy ?? null) === (reqBy as any)
  ) {
    return { ok: true, written: false };
  }
  await db
    .update(users)
    .set({ login, systemRole: role as any, accessEnabled: access, deleteRequestedAt: reqAt, deleteRequestedBy: reqBy as any, updatedAt: ts })
    .where(
      and(
        eq(users.id, employeeId as any),
        sql`(${users.login}, ${users.systemRole}, ${users.accessEnabled}, ${users.deleteRequestedAt}, ${users.deleteRequestedBy}) is distinct from (${login}, ${role}, ${access}, ${reqAt}, ${reqBy})`,
      ),
    );
  return { ok: true, written: true };
}

/** Кред: пустой хэш — DELETE (как rebuild_user), иначе upsert. Вне синка — гард не нужен. */
async function writeCredentialStrict(employeeId: string, passwordHash: string | null): Promise<void> {
  const ts = nowMs();
  const hash = String(passwordHash ?? '').trim();
  if (!hash) {
    await db.delete(userCredentials).where(eq(userCredentials.userId, employeeId as any));
    return;
  }
  await db
    .insert(userCredentials)
    .values({ userId: employeeId as any, passwordHash: hash, createdAt: ts, updatedAt: ts })
    .onConflictDoUpdate({
      target: userCredentials.userId,
      set: { passwordHash: hash, updatedAt: ts },
    });
}

async function getSectionNameById(sectionId: string | null) {
  if (!sectionId) return null;
  const sectionTypeId = await getEntityTypeIdByCode('section');
  if (!sectionTypeId) return null;
  const nameDefId = await getAttributeDefId(sectionTypeId, 'name');
  if (!nameDefId) return null;

  const row = await db
    .select({ valueJson: attributeValues.valueJson })
    .from(attributeValues)
    .where(and(eq(attributeValues.entityId, sectionId as any), eq(attributeValues.attributeDefId, nameDefId as any), isNull(attributeValues.deletedAt)))
    .limit(1);
  const raw = row[0]?.valueJson ? safeJsonParse(String(row[0].valueJson)) : null;
  return raw == null || raw === '' ? null : String(raw);
}

/**
 * A credential change (new password) or an account disable must invalidate any
 * existing refresh tokens — otherwise a stolen/leaked token survives the
 * standard remediation. A role/login-only change does not (permissions are
 * resolved fresh per request). (security-hardening-2026-06)
 */
export function shouldRevokeRefreshTokensOnAuthChange(args: {
  login?: string | null;
  passwordHash?: string | null;
  systemRole?: string | null;
  accessEnabled?: boolean | null;
}): boolean {
  return args.passwordHash !== undefined || args.accessEnabled === false;
}

export async function setEmployeeAuth(
  employeeId: string,
  args: { login?: string | null; passwordHash?: string | null; systemRole?: string | null; accessEnabled?: boolean | null },
) {
  // B3/R4b: пишем в strict (users + user_credentials), EAV-зеркало удерживает
  // только HR-хвост. Частичное обновление достраивается текущей строкой —
  // семантика полного rebuild, как у rebuild_user.
  const current = (
    await db.select().from(users).where(eq(users.id, employeeId as any)).limit(1)
  )[0] as typeof users.$inferSelect | undefined;
  const login = args.login !== undefined ? (args.login ? normalizeLogin(args.login) : '') : (current?.login ?? '');
  const r = await upsertUsersStrict(employeeId, {
    login,
    systemRole: args.systemRole !== undefined ? (args.systemRole ?? 'employee') : (current?.systemRole ?? 'employee'),
    accessEnabled: args.accessEnabled !== undefined ? args.accessEnabled === true : (current?.accessEnabled ?? false),
    deleteRequestedAt: current?.deleteRequestedAt ?? null,
    deleteRequestedBy: (current?.deleteRequestedBy as string | null) ?? null,
  });
  if (!r.ok) return r;
  if (args.passwordHash !== undefined) await writeCredentialStrict(employeeId, args.passwordHash);

  // For a brand-new user this is a harmless no-op (no tokens yet).
  if (shouldRevokeRefreshTokensOnAuthChange(args)) {
    await db.delete(refreshTokens).where(eq(refreshTokens.userId, employeeId));
  }

  return { ok: true as const };
}

/**
 * Pure seeding decision for `section_access` on role assignment: the value to
 * write, or null for "leave as is". Never overwrites a configured matrix (a
 * role CHANGE keeps hand-tuned sections — the section lists are the final
 * word); an empty seed (pending/employee/unknown) writes nothing.
 */
export function sectionAccessSeedValue(existingRaw: unknown, role: string): string | null {
  const existing = parseSectionMembership(existingRaw);
  if (Object.keys(existing).length > 0) return null;
  const seed = seedMembershipForRole(role);
  if (Object.keys(seed).length === 0) return null;
  return serializeSectionMembership(seed);
}

/**
 * Assigning a role used to write ONLY system_role — without a section_access
 * attribute the Ф3 section write-gate is fail-open and client tabs are not
 * filtered (review finding on PR #707). Seed the role's default membership
 * whenever the account has none.
 */
/**
 * B3/R2: единственная САНКЦИОНИРОВАННАЯ точка записи доступов по разделам.
 *
 * До неё `section_access` писали две страницы клиента generic-вызовом `setAttr`
 * через синк. Это давало две беды. Во-первых, атрибут суперадминского уровня
 * ехал по общему пути записи, и защищать его приходилось backstop'ом в
 * ledger-гейте — то есть запретом, а не отсутствием канала. Во-вторых, в
 * значение попадало что угодно: разбор миграции 0086 наткнулся на уровень
 * `null`, от которого пришлось отдельно обороняться в SQL (иначе NOT NULL ронял
 * транзакцию чужого пуша).
 *
 * Здесь форма проверяется ГРОМКО. Санитайзер `parseSectionMembership` —
 * канонический и молча роняет неизвестные разделы и уровни; для фонового чтения
 * это правильно, а для явного админского действия — нет: администратор должен
 * узнать, что половина его выбора не сохранилась. Поэтому санитайзер работает
 * как проверка: расхождение по числу ключей = отказ с перечислением отвергнутых.
 *
 * Пишет по-прежнему в EAV — на R2 он остаётся источником правды, строгие таблицы
 * держатся триггерами. На R4 сюда придёт запись в user_section_access, и это
 * будет правка ОДНОЙ функции, а не двух страниц клиента.
 */
export async function setEmployeeSectionAccess(employeeId: string, rawMembership: unknown) {
  const employeeTypeId = await getEmployeeTypeId();
  if (!employeeTypeId) return { ok: false as const, error: 'тип сотрудника не найден' };

  const owner = await db
    .select({ typeId: entities.typeId, deletedAt: entities.deletedAt })
    .from(entities)
    .where(eq(entities.id, employeeId as any))
    .limit(1);
  if (!owner[0] || String(owner[0].typeId) !== String(employeeTypeId)) {
    return { ok: false as const, error: 'сотрудник не найден' };
  }
  if (owner[0].deletedAt != null) return { ok: false as const, error: 'сотрудник удалён' };

  if (rawMembership == null || typeof rawMembership !== 'object' || Array.isArray(rawMembership)) {
    return { ok: false as const, error: 'ожидался объект «раздел → уровень»' };
  }
  const incoming = rawMembership as Record<string, unknown>;
  const membership = parseSectionMembership(incoming);
  const rejected = Object.keys(incoming).filter((key) => !(key in membership));
  if (rejected.length > 0) {
    return {
      ok: false as const,
      error: `неизвестный раздел или уровень: ${rejected.map((k) => `${k}=${String(incoming[k])}`).join(', ')}`,
    };
  }

  // B3/R4b: пишем в user_section_access. Семантика та же, что у rebuild_user_sections:
  // живые строки — upsert, всё, чего в желаемом наборе нет, — тумбстоун. Пишем только
  // дельту (инвариант 1 R4b: холостой бамп без изменения данных теряет строку).
  if (!(await usersRowExists(employeeId))) {
    return { ok: false as const, error: 'учётной записи нет — сначала задайте логин' };
  }
  const ts = nowMs();
  const current = await db
    .select({
      id: userSectionAccess.id,
      sectionId: userSectionAccess.sectionId,
      level: userSectionAccess.level,
      deletedAt: userSectionAccess.deletedAt,
    })
    .from(userSectionAccess)
    .where(eq(userSectionAccess.userId, employeeId as any));
  for (const step of planSectionAccessWrites(current as SectionAccessRow[], membership)) {
    if (step.kind === 'keep') continue;
    if (step.kind === 'revoke') {
      await db
        .update(userSectionAccess)
        .set({ deletedAt: ts, updatedAt: ts })
        .where(and(eq(userSectionAccess.id, step.rowId as any), isNull(userSectionAccess.deletedAt)));
      continue;
    }
    if (step.kind === 'insert') {
      await db.insert(userSectionAccess).values({
        id: randomUUID(),
        userId: employeeId as any,
        sectionId: step.sectionId,
        level: step.level,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      });
      continue;
    }
    if (step.kind === 'revive') {
      // Оживление тумбстоуна: фильтр `deleted_at IS NULL` здесь ЗАПРЕЩЁН — он
      // отсёк бы ровно ту строку, которую оживляем, и выдача молча ничего бы не
      // сделала (замер на стенде lane1, 25.11.2026: сервер отвечал ok, а раздел
      // оставался снятым).
      await db
        .update(userSectionAccess)
        .set({ level: step.level, updatedAt: ts, deletedAt: null })
        .where(eq(userSectionAccess.id, step.rowId as any));
      continue;
    }
    // update: живая строка меняет уровень (тумбстоун она не бывает — его оживляет revive).
    await db
      .update(userSectionAccess)
      .set({ level: step.level, updatedAt: ts, deletedAt: null })
      .where(and(eq(userSectionAccess.id, step.rowId as any), isNull(userSectionAccess.deletedAt)));
  }
  return { ok: true as const, membership };
}

/**
 * Разделы аккаунта ИЗ КАНОНА — база дельта-двери и решения о засеве.
 *
 * ПРАВИЛО, КОТОРОЕ ЗДЕСЬ НЕЛЬЗЯ НАРУШАТЬ: база записи читается из того же
 * хранилища, куда идёт запись. Пишем сейчас в EAV (строгие таблицы держатся
 * триггерами) — значит и базу берём в EAV.
 *
 * Брать базу из strict было бы соблазнительно: это будущий канон, и там она уже
 * лежит. Но зеркало имеет право не собраться — барьер `EXCEPTION WHEN others` в
 * `rebuild_user_sections` глотает отказ, пишет его в `users_mirror_failures`
 * (0087) и НЕ роняет писателя. Тогда strict пуст, а EAV полон, и дельта,
 * наложенная на пустую базу, записала бы усечённый набор — то есть soft-delete
 * всех реальных доступов человека. Отказ ПОКАЗА превратился бы в порчу КАНОНА,
 * причём необратимую и молчаливую.
 *
 * Свойство, ради которого дверь заведена, при этом сохраняется целиком: база
 * читается НА СЕРВЕРЕ, а не приходит от клиента, поэтому протухшая реплика
 * машины по-прежнему не может ничего откатить.
 *
 * На R4b переезжает на `user_section_access` — одновременно с писателем и
 * сносом триггеров, не раньше и не позже.
 * B3/R4b: ПЕРЕЕХАЛО. База читается из `user_section_access` — из того же
 * хранилища, куда идёт запись (писатель — setEmployeeSectionAccess выше).
 * Свойство двери сохранено: база читается НА СЕРВЕРЕ, протухший клиент откатить
 * ничего не может.
 */
async function readCanonSectionMembership(employeeId: string): Promise<Record<string, string>> {
  const rows = await db
    .select({ sectionId: userSectionAccess.sectionId, level: userSectionAccess.level })
    .from(userSectionAccess)
    .where(and(eq(userSectionAccess.userId, employeeId as any), isNull(userSectionAccess.deletedAt)));
  const membership: Record<string, string> = {};
  for (const r of rows) membership[String(r.sectionId)] = String(r.level);
  return membership;
}

/**
 * B3/R4a: выдать или снять ОДИН раздел. Дверь, которой нельзя откатить чужую
 * работу.
 *
 * Дверь полного набора (`setEmployeeSectionAccess`) перезаписывает матрицу
 * целиком: всё, чего нет в присланном наборе, снимается. Пока клиент строит
 * этот набор из своей реплики, а реплика свежая, это верно. Но обе страницы
 * доступов берут базу из ЛОКАЛЬНОГО EAV, а после cutover локальный EAV
 * замерзает — и тогда один клик «выдать раздел» на не обновлённой машине
 * молча вернул бы матрицу к состоянию на день заморозки, отобрав всё
 * выданное после. Без ошибки, без лога, с надписью «сохранено».
 *
 * Лечится не порядком выката, а формой вызова: база набора берётся ЗДЕСЬ, на
 * сервере, из строгой таблицы, а от клиента приходит только сама правка. Тогда
 * протухший клиент физически не может ничего откатить — он не присылает того,
 * что могло бы быть откачено.
 *
 * Форма проверяется так же громко, как у полного набора, но громкость
 * адресная: незнакомый раздел или уровень В ПРАВКЕ — отказ с именем виновника,
 * а legacy-мусор в уже сохранённой базе молча отбрасывается санитайзером (он
 * там от прежних версий каталога, и админ за него не отвечает).
 */
export async function setEmployeeSectionAccessOne(employeeId: string, sectionId: string, level: unknown) {
  const applied = applySectionAccessDelta(await readCanonSectionMembership(employeeId), sectionId, level);
  if (!applied.ok) return applied;
  return setEmployeeSectionAccess(employeeId, applied.membership);
}

/**
 * Чистая часть дельты: наложить правку одного раздела на сохранённую базу.
 *
 * Асимметрия громкости здесь намеренная и в этом весь смысл функции:
 * — ПРАВКА проверяется строго и отказывает с именем виновника (админ должен
 *   узнать, что его выбор не сохранился — тот же принцип, что в двери полного
 *   набора);
 * — БАЗА прогоняется через санитайзер молча: в ней может лежать раздел из
 *   прежней версии каталога, и отказывать админу за чужой legacy-мусор значило
 *   бы запереть его без единого рабочего действия.
 */
export function applySectionAccessDelta(
  storedBase: unknown,
  sectionId: string,
  level: unknown,
): { ok: true; membership: Record<string, string> } | { ok: false; error: string } {
  const section = String(sectionId ?? '').trim();
  if (!section) return { ok: false, error: 'раздел не указан' };
  const rawLevel = level == null ? null : String(level).trim();
  if (rawLevel !== null && rawLevel !== 'viewer' && rawLevel !== 'editor') {
    return { ok: false, error: `неизвестный уровень: ${section}=${String(level)}` };
  }
  if (rawLevel !== null && !(section in parseSectionMembership({ [section]: rawLevel }))) {
    return { ok: false, error: `неизвестный раздел: ${section}` };
  }

  const membership = { ...(parseSectionMembership(storedBase) as Record<string, string>) };
  if (rawLevel === null) delete membership[section];
  else membership[section] = rawLevel;
  return { ok: true, membership };
}

export async function seedSectionAccessIfMissing(employeeId: string, role: string) {
  // B3/R4b: решение «засеивать?» — по канону из strict (см. док readCanonSectionMembership).
  // Через засев проходит смена роли пятью путями, и решение по пустому хранилищу
  // обнулило бы вручную настроенную матрицу доступов до дефолтной.
  const existingRaw = await readCanonSectionMembership(employeeId);
  const value = sectionAccessSeedValue(existingRaw, role);
  if (value == null) return { ok: true as const, seeded: false };
  const r = await setEmployeeSectionAccess(employeeId, JSON.parse(value));
  return r.ok ? { ok: true as const, seeded: true } : { ok: false as const, seeded: false };
}

export async function setEmployeeDeleteRequest(
  employeeId: string,
  args: { requestedAt?: number | null; requestedById?: string | null; requestedByUsername?: string | null },
) {
  // B3/R4b: пишем в `users`. `requestedByUsername` больше не пишется никуда:
  // копия логина инициатора умерла на R4a, имя резолвится из `users.delete_requested_by`
  // при чтении. Параметр оставлен в сигнатуре, чтобы вызывающие не переписывались.
  const cur = (
    await db.select().from(users).where(eq(users.id, employeeId as any)).limit(1)
  )[0] as typeof users.$inferSelect | undefined;
  if (!cur) return { ok: false as const, error: 'учётной записи нет' };
  const at =
    args.requestedAt !== undefined
      ? (args.requestedAt == null || !Number.isFinite(Number(args.requestedAt)) ? null : Number(args.requestedAt))
      : (cur.deleteRequestedAt ?? null);
  let by =
    args.requestedById !== undefined ? (args.requestedById ?? null) : ((cur.deleteRequestedBy as string | null) ?? null);
  if (at == null) by = null;
  else if (by != null && !(await usersRowExists(by))) by = null;
  const r = await upsertUsersStrict(employeeId, {
    login: cur.login,
    systemRole: cur.systemRole,
    accessEnabled: cur.accessEnabled === true,
    deleteRequestedAt: at,
    deleteRequestedBy: by,
  });
  return r.ok ? { ok: true as const } : { ok: false as const, error: 'запись не удалась' };
}

/**
 * B3/R4b: именованный отзыв аккаунта (ex-merge-flow). Soft-delete строки + гашение
 * доступа + явное удаление секрета и настроек (каскада на soft-delete нет).
 * Тумбстоун публикуется обычным путём (триггер 0103) — снятый логин освобождается,
 * а в репликах парка строка гаснет, а не застревает живой.
 */
export async function revokeAccount(employeeId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ts = nowMs();
  const cur = (
    await db.select().from(users).where(eq(users.id, employeeId as any)).limit(1)
  )[0] as typeof users.$inferSelect | undefined;
  if (!cur) return { ok: false as const, error: 'учётной записи нет' };
  if (cur.deletedAt == null || cur.accessEnabled === true) {
    await db
      .update(users)
      .set({ deletedAt: cur.deletedAt ?? ts, accessEnabled: false, updatedAt: ts })
      .where(
        and(
          eq(users.id, employeeId as any),
          sql`(${users.deletedAt}, ${users.accessEnabled}) is distinct from (${cur.deletedAt ?? ts}, ${false})`,
        ),
      );
  }
  await db.delete(userCredentials).where(eq(userCredentials.userId, employeeId as any));
  await db.delete(userSettings).where(eq(userSettings.userId, employeeId as any));
  await db.delete(refreshTokens).where(eq(refreshTokens.userId, employeeId));
  return { ok: true as const };
}

export async function setEmployeeFullName(employeeId: string, fullName: string | null) {
  const defId = await getEmployeeFullNameDefId();
  if (!defId) return { ok: false as const, error: 'определение full_name не найдено' };
  await upsertAttrValue(employeeId, defId, fullName ? String(fullName).trim() : null);
  return { ok: true as const };
}

export async function setEmployeeChatDisplayName(employeeId: string, chatDisplayName: string | null) {
  const defId = await getEmployeeChatDisplayNameDefId();
  if (!defId) return { ok: false as const, error: 'определение chat_display_name не найдено' };
  await upsertAttrValue(employeeId, defId, chatDisplayName ? String(chatDisplayName).trim() : null);
  return { ok: true as const };
}

export async function getEmployeeProfileById(employeeId: string) {
  const auth = await getEmployeeAuthById(employeeId);
  if (!auth) return null;

  const fullNameDefId = await getEmployeeFullNameDefId();
  const chatDisplayDefId = await getEmployeeChatDisplayNameDefId();
  const roleDefId = await getEmployeeAttrDefId('role');
  const sectionDefId = await getEmployeeAttrDefId('section_id');
  const messengerDefs = await getEmployeeMessengerDefIds();
  // B6.1b-3: HR-поля профиля — из строгой employees; в EAV остаётся chat_display_name
  // (настройки) и, пока строгой строки нет, HR-хвост как фолбэк.
  const strict = await getStrictEmployee(employeeId);
  const defIds = [
    chatDisplayDefId,
    ...(strict ? [] : [fullNameDefId, roleDefId, sectionDefId, messengerDefs?.telegramLoginDefId, messengerDefs?.maxLoginDefId]),
  ].filter(Boolean) as string[];

  const vals =
    defIds.length === 0
      ? []
      : await db
          .select({ attributeDefId: attributeValues.attributeDefId, valueJson: attributeValues.valueJson })
          .from(attributeValues)
          .where(and(eq(attributeValues.entityId, employeeId as any), inArray(attributeValues.attributeDefId, defIds as any), isNull(attributeValues.deletedAt)))
          .limit(100);

  const byDefId: Record<string, unknown> = {};
  for (const v of vals as any[]) {
    byDefId[String(v.attributeDefId)] = safeJsonParse(v.valueJson ? String(v.valueJson) : null);
  }

  const fullName = strict ? String(strict.fullName ?? '').trim() : fullNameDefId ? String(byDefId[fullNameDefId] ?? '').trim() : '';
  const chatDisplayName = chatDisplayDefId ? String(byDefId[chatDisplayDefId] ?? '').trim() : '';
  const telegramLogin = strict
    ? String(strict.telegramLogin ?? '').trim()
    : messengerDefs?.telegramLoginDefId
      ? String(byDefId[messengerDefs.telegramLoginDefId] ?? '').trim()
      : '';
  const maxLogin = strict
    ? String(strict.maxLogin ?? '').trim()
    : messengerDefs?.maxLoginDefId
      ? String(byDefId[messengerDefs.maxLoginDefId] ?? '').trim()
      : '';
  const position = strict ? String(strict.role ?? '').trim() : roleDefId ? String(byDefId[roleDefId] ?? '').trim() : '';
  const sectionId = strict ? String(strict.sectionId ?? '').trim() : sectionDefId ? String(byDefId[sectionDefId] ?? '').trim() : '';
  const sectionName = sectionId ? await getSectionNameById(sectionId) : null;

  return {
    id: employeeId,
    login: auth.login,
    role: normalizeRole(auth.login, auth.systemRole),
    fullName,
    chatDisplayName,
    telegramLogin,
    maxLogin,
    position,
    sectionId: sectionId || null,
    sectionName,
  };
}

export async function setEmployeeProfile(
  employeeId: string,
  args: {
    fullName?: string | null;
    position?: string | null;
    sectionName?: string | null;
    chatDisplayName?: string | null;
    telegramLogin?: string | null;
    maxLogin?: string | null;
  },
) {
  if (args.fullName !== undefined) {
    const r = await setEmployeeFullName(employeeId, args.fullName);
    if (!r.ok) return r;
  }
  if (args.chatDisplayName !== undefined) {
    const r = await setEmployeeChatDisplayName(employeeId, args.chatDisplayName);
    if (!r.ok) return r;
  }
  if (args.telegramLogin !== undefined) {
    const defs = await getEmployeeMessengerDefIds();
    if (!defs) return { ok: false as const, error: 'определение telegram_login не найдено' };
    await upsertAttrValue(employeeId, defs.telegramLoginDefId, args.telegramLogin ? String(args.telegramLogin).trim() : null);
  }
  if (args.maxLogin !== undefined) {
    const defs = await getEmployeeMessengerDefIds();
    if (!defs) return { ok: false as const, error: 'определение max_login не найдено' };
    await upsertAttrValue(employeeId, defs.maxLoginDefId, args.maxLogin ? String(args.maxLogin).trim() : null);
  }
  if (args.position !== undefined) {
    const roleDefId = await getEmployeeAttrDefId('role');
    if (!roleDefId) return { ok: false as const, error: 'определение роли не найдено' };
    await upsertAttrValue(employeeId, roleDefId, args.position ? String(args.position).trim() : null);
  }
  if (args.sectionName !== undefined) {
    const sectionDefId = await getEmployeeAttrDefId('section_id');
    if (!sectionDefId) return { ok: false as const, error: 'определение section_id не найдено' };
    const sectionId = args.sectionName ? await ensureSectionEntity(args.sectionName) : null;
    await upsertAttrValue(employeeId, sectionDefId, sectionId);
  }
  return { ok: true as const };
}

export async function setEmployeeNamePartsFromFullName(employeeId: string, fullNameRaw: string | null | undefined) {
  const fullName = String(fullNameRaw ?? '').trim();
  if (!fullName) return { ok: true as const };
  const parts = fullName.split(/\s+/).filter(Boolean);
  const lastName = parts[0] ?? '';
  const firstName = parts[1] ?? '';
  const middleName = parts.length > 2 ? parts.slice(2).join(' ') : '';

  const lastNameDefId = await getEmployeeAttrDefId('last_name');
  const firstNameDefId = await getEmployeeAttrDefId('first_name');
  const middleNameDefId = await getEmployeeAttrDefId('middle_name');

  if (lastNameDefId && lastName) await upsertAttrValue(employeeId, lastNameDefId, lastName);
  if (firstNameDefId && firstName) await upsertAttrValue(employeeId, firstNameDefId, firstName);
  if (middleNameDefId && middleName) await upsertAttrValue(employeeId, middleNameDefId, middleName);

  return { ok: true as const };
}

/**
 * B3/R4a: занятость логина спрашивается у той же таблицы, которая её и держит.
 * Уникальность живых логинов обеспечивает частичный индекс `users_login_live_uq`
 * (0086), а проверка ходила в EAV — то есть форма и БД отвечали из разных
 * источников. Пока они совпадают, это незаметно; после cutover форма сказала бы
 * «свободен», а запись упёрлась бы в 23505. Отозванные аккаунты логин не
 * держат — ровно как частичный индекс.
 */
export async function isLoginTaken(login: string, exceptEmployeeId?: string | null) {
  const normalized = normalizeLogin(login);
  if (!normalized) return false;
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.login, normalized), isNull(users.deletedAt)))
    .limit(10);
  return rows.some((r) => String(r.id) !== String(exceptEmployeeId ?? ''));
}

export function isSuperadminLogin(login: string) {
  return normalizeLogin(login) === SUPERADMIN_LOGIN;
}

/**
 * «База не девственная» для bootstrap-гейта суперадмина: существует ли хоть
 * один пароль. B3/R4a — спрашиваем у `user_credentials`, где пароли и лежат.
 * Прежняя форма (`listEmployeesAuth().some(hasPassword)`) после cutover
 * ослабевала бы ровно в том сценарии, ради которого гейт написан: живая база
 * с замороженным EAV выглядела бы девственной, и первый неаутентифицированный
 * вызывающий стал бы суперадмином.
 */
export async function anyCredentialsExist(): Promise<boolean> {
  const rows = await db.select({ userId: userCredentials.userId }).from(userCredentials).limit(1);
  return rows.length > 0;
}

/**
 * B3/R4a: суперадмин ищется в строгой таблице. Это цель переназначения ВСЕХ
 * входящих ссылок удаляемого сотрудника (`reassignUserReferences`), поэтому
 * резолв по замороженному EAV означал бы, что передача роли суперадмина
 * невидима, а данные уезжают прежнему владельцу роли.
 */
export async function getSuperadminUserId(): Promise<string | null> {
  const byRole = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.systemRole, 'superadmin'), isNull(users.deletedAt)))
    .limit(1)
    .catch(() => []);
  if (byRole[0]?.id) return String(byRole[0].id);
  const byLogin = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.login, SUPERADMIN_LOGIN), isNull(users.deletedAt)))
    .limit(1)
    .catch(() => []);
  return byLogin[0]?.id ? String(byLogin[0].id) : null;
}
