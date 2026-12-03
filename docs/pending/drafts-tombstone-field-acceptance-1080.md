# ⏳ Черновики: полевая приёмка после выкатки (промт КАРМАНА #1080)

**Раздел:** [PENDING_FOLLOWUPS](../PENDING_FOLLOWUPS.md) → «⏳ Ждёт внешнего окна / события»

## Что сделано (код, PR)

Съём черновика доведён до конца по трём правилам примитива (общий модуль
`shared/src/domain/cardDraftSyncRules.ts`, клиент и сервер читают его).
Код слит в `main`: **PR #2326** (`6f496d94`), CI зелёный; промт КАРМАНА #1080 —
**в архиве**. Документы — PR #2327 (`9eb2508e`).

* **П1** — сервер не отбивает съём черновика гейтом устаревания
  (`backend-api/src/services/sync/applyPushBatch.ts`);
* **П2** — pull не применяет живую серверную копию поверх неподтверждённого
  локального съёма (`electron-app/src/main/services/syncService.ts`);
* **П3** — отказ по съёму не снимает черновик с очереди (там же);
* плюс гонка в карточке: поздний автосейв больше не воскрешает снятый черновик
  (`useDraftWriteGuard.clearDraftSafely` + восемь карточек).

Замер ДО правки (прод, read-only, 03.12): `card_drafts` — 2428 строк (2417 общих
старых uuid v4), живых 36; в журнале сервера `server.sync.conflict_resolved` по
`card_drafts` каждые 2–5 минут (client PC76, user sapegin) — один и тот же отпечаток
часами. План — [`plans/karman-1080-drafts-tombstone-2026-12.md`](../plans/karman-1080-drafts-tombstone-2026-12.md).

## Что нужно от владельца

1. **Выкатка** бэкенда (часть П1) и клиента (П2, П3, гонка автосейва) — шаг
   владельца, прод не трогаем.
2. **Полевая приёмка** на двух машинах (PC76 — оператор sapegin, PC79 — valstan):
   * открыть карточку, набрать правку, сохранить карточку ⇒ черновик **уходит** и
     **не появляется** снова в панели «Черновики»;
   * в журнале сервера (`~/MatricaRMZ/backend-api/logs/critical-events.ndjson`) нет
     `server.sync.conflict_resolved` с таблицей `card_drafts` для этих машин;
   * в продовой таблице `card_drafts` число живых строк падает (съём доезжает).
3. **Про общие старые черновики** (uuid v4) — см. отдельный пункт
   [уборка кучи общих черновиков](card-drafts-legacy-pile-cleanup-1080.md).

## Где смотреть

* План нитки: [`plans/karman-1080-drafts-tombstone-2026-12.md`](../plans/karman-1080-drafts-tombstone-2026-12.md).
* Правила примитива: `shared/src/domain/cardDraftSyncRules.ts`.
* Сторожа: `electron-app/src/main/services/sync/cardDraftSyncRules.guard.test.ts`,
  `backend-api/src/services/sync/cardDraftTombstone.guard.test.ts`.
