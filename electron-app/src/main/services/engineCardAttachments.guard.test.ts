import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/sqlite-core';

import { erpEngineCards } from '../../main/database/schema.js';

/**
 * B6.2-1b-ii: вложения карточки двигателя (`attachments`, `passport_attachments`,
 * `reclamation_attachments`) живут в строгих колонках реплики и в синх-контракте.
 *
 * Сторож держит весь путь поля: запись дверью карточки → локальная реплика →
 * push/DTO → серверный merge → публикатор → pull → клиентские DDL и колонки.
 * Пропуск любого звена — молчаливая потеря вложений после первого pull.
 */
const COLUMNS = ['attachments_json', 'passport_attachments_json', 'reclamation_attachments_json'] as const;

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
}

const DTO = src('../../../../shared/src/sync/dto.ts');
const REGISTRY = src('../../../../shared/src/sync/registry.ts');
const APPLY = src('../../../../backend-api/src/services/sync/applyPushBatch.ts');
const PUBLISHER = src('../../../../backend-api/src/services/sync/dictionarySyncPublisherService.ts');
const DOOR = src('../../../../backend-api/src/services/engineStrictService.ts');
const SYNC_SERVICE = src('syncService.ts');
const SCHEMA = src('../database/schema.ts');
const ELECTRON_MIGRATE = src('../database/migrate.ts');
const ELECTRON_CHAIN = src('migrations/clientSchemaMigrations.ts');
const WEB_MIGRATE = src('../../../../client-core/src/db/migrate.ts');
const WEB_COMPAT = src('../../../../client-core/src/db/migrations/clientSchemaCompatible.ts');
const ANDROID_MIGRATE = src('../../../../android-app/src/db/migrate.ts');
const ANDROID_COMPAT = src('../../../../android-app/src/db/migrations/clientSchemaCompatible.ts');
const CARD = src('../../renderer/src/ui/pages/EngineDetailsPage.tsx');
const FILE_SEARCH = src('../ipc/register/fileSearch.ts');

describe('вложения карточки двигателя: колонки реплики', () => {
  it('в схеме десктопа есть все три nullable-колонки', () => {
    const columns = getTableConfig(erpEngineCards).columns;
    for (const name of COLUMNS) {
      const column = columns.find((c) => c.name === name);
      expect(column, `в клиентской схеме нет ${name}`).toBeTruthy();
      expect(column?.notNull, `${name} должен быть nullable`).toBe(false);
    }
  });

  it('DDL всех клиентов содержит колонки и шаг схемы 23→24', () => {
    for (const text of [ELECTRON_MIGRATE, WEB_MIGRATE, ANDROID_MIGRATE, ELECTRON_CHAIN, WEB_COMPAT, ANDROID_COMPAT]) {
      for (const name of COLUMNS) expect(text, `в DDL клиента нет ${name}`).toContain(name);
      expect(text).toContain('ALTER TABLE erp_engine_cards ADD COLUMN');
    }
    for (const text of [ELECTRON_CHAIN, WEB_COMPAT, ANDROID_COMPAT]) {
      expect(text).toContain('from: 23');
      expect(text).toContain('to: 24');
      expect(text).toContain('CURRENT_CLIENT_SCHEMA_VERSION = 25');
    }
    expect(SCHEMA).toContain("text('attachments_json')");
    expect(SCHEMA).toContain("text('passport_attachments_json')");
    expect(SCHEMA).toContain("text('reclamation_attachments_json')");
  });
});

describe('вложения карточки двигателя: синх-контракт', () => {
  it('DTO и реестр несут три поля', () => {
    for (const name of COLUMNS) {
      expect(DTO).toContain(`${name}: z.string().nullable().optional()`);
      expect(REGISTRY).toContain(`dto: '${name}'`);
    }
  });

  it('серверный push применяет поля с COALESCE и публикатор их везёт', () => {
    expect(APPLY).toContain('attachmentsJson: t(r.attachments_json)');
    expect(APPLY).toContain('passportAttachmentsJson: t(r.passport_attachments_json)');
    expect(APPLY).toContain('reclamationAttachmentsJson: t(r.reclamation_attachments_json)');
    expect(APPLY).toContain('attachmentsJson: sql`COALESCE(excluded.attachments_json, ${erpEngineCards.attachmentsJson})`');
    expect(APPLY).toContain('passportAttachmentsJson: sql`COALESCE(excluded.passport_attachments_json, ${erpEngineCards.passportAttachmentsJson})`');
    expect(APPLY).toContain('reclamationAttachmentsJson: sql`COALESCE(excluded.reclamation_attachments_json, ${erpEngineCards.reclamationAttachmentsJson})`');
    expect(PUBLISHER).toContain("attachments_json: textOrNullIn(row, 'attachmentsJson')");
    expect(PUBLISHER).toContain("passport_attachments_json: textOrNullIn(row, 'passportAttachmentsJson')");
    expect(PUBLISHER).toContain("reclamation_attachments_json: textOrNullIn(row, 'reclamationAttachmentsJson')");
  });

  it('серверная дверь принимает поля вложений', () => {
    expect(DOOR).toContain('attachments_json: textOrNull');
    expect(DOOR).toContain('passport_attachments_json: textOrNull');
    expect(DOOR).toContain('reclamation_attachments_json: textOrNull');
    expect(DOOR).toContain('attachmentsJson: textOrNullDb(patch.attachments_json) ?? null');
  });

  it('pull-разбор и conflict-set клиента не теряют колонки', () => {
    expect(SYNC_SERVICE).toContain('attachmentsJson: txt(payload.attachments_json)');
    expect(SYNC_SERVICE).toContain('passportAttachmentsJson: txt(payload.passport_attachments_json)');
    expect(SYNC_SERVICE).toContain('reclamationAttachmentsJson: txt(payload.reclamation_attachments_json)');
    expect(SYNC_SERVICE).toContain('attachmentsJson: sql`excluded.attachments_json`');
    expect(SYNC_SERVICE).toContain('passportAttachmentsJson: sql`excluded.passport_attachments_json`');
    expect(SYNC_SERVICE).toContain('reclamationAttachmentsJson: sql`excluded.reclamation_attachments_json`');
  });
});

describe('вложения карточки двигателя: запись дверью', () => {
  it('рендер пишет три списка через engines:card:save, а не EAV-путём', () => {
    expect(CARD).toContain('window.matrica.engines.card.save({');
    expect(CARD).toContain('fields: { [code]: next }');
    expect(CARD).toContain("saveEngineAttachments('attachments', next)");
    expect(CARD).toContain("saveEngineAttachments('passport_attachments', next)");
    expect(CARD).toContain("saveEngineAttachments('reclamation_attachments', next)");
    expect(CARD).not.toContain("saveAttr('attachments'");
    expect(CARD).not.toContain("saveAttr('passport_attachments'");
    expect(CARD).not.toContain("saveAttr('reclamation_attachments'");
  });

  it('фоновый автодобор пишет вложения той же дверью', () => {
    expect(FILE_SEARCH).toContain('saveEngineCardGated(');
    expect(FILE_SEARCH).toContain('{ attachments: files }');
    expect(FILE_SEARCH).not.toContain("setEngineAttribute(db, engineId, 'attachments'");
  });
});
