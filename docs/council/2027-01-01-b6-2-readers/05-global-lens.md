# Глобальная линза: B6.2 — читатели уже мигрированных доменов

> Первая линза совета (протокол §5). Вопрос: есть ли **уже готовый** обработчик, который делает это?

## Ритуал трёх строк

**Кандидат.** Отчётный снапшот `loadSnapshot` — `electron-app/src/main/services/reports/context.ts:204-313` —
уже умеет накладывать строгую реплику поверх EAV с сохранением легаси-атрибутов (`department` — `:260-279`,
B5d; `employee` — `:280-306`, B6.1b-2). Реплики доменов: `engineCardsReplica.ts`
(`mergeStrictCardAttrs` `:232-246`, `CODE_TO_COL` `:22-88`), `contractPaymentsReplica.ts:32-61,118-119`,
`directoryDepartmentsReplica.ts:73-98`, `directoryServicesReplica.ts:31-51`, `toolsService.ts:524-535`.
Механизм вложений: `file_assets` (`backend-api/src/database/schema.ts:360-399`) + IPC `files:*`
(`electron-app/src/main/ipc/register/files.ts:38-336`) + UI `AttachmentsPanel.tsx` / `AttachmentsModule.tsx` +
авторизация чтения `backend-api/src/services/fileAccessService.ts:33-119,248-323`.

**Дубль.** Нет. Второго снапшота, второй реплики карточки двигателя или второго модуля вложений в проекте нет;
писать новый модуль значило бы завести копию существующего. В `docs/GLOBAL_MODULES.md` подходящей записи нет —
искали в §«Реестр» (65 строк реестра), в `docs/CODEBASE_MAP.md` и в `shared/src/domain/*`.

**Действие.** Доработать существующие: перенести уже готовый оверлей «строгая реплика поверх EAV» на
`engine`, `contract`, `counterparty`, `engine_brand`, `service` в `loadSnapshot` по образцу `department`/
`employee`; вложения — строгие JSON-колонки по образцу `employees.attachments_json`
(`backend-api/src/database/schema.ts:1179`) и `erp_production_programs.attachments` (`:3007`).

## Что из этого следует для плана

- Новый модуль не заводится; работа — это правки `reports/context.ts`, реплик и (если совет решит) колонок.
- Образец перехода уже проверен тестом: `electron-app/src/main/services/reports/employeesSnapshot.test.ts:40-43`.
- Механизм вложений **не** хранит связь «карточка ↔ файл»: она живёт в JSON-значении. Любое решение по
  вложениям обязано либо добавить колонки, либо добавить связь — третьего пути в коде нет.

## Покрытие линзы

- `dimensions_done`: реестр глобальных модулей; карта монорепо; точка входа снапшота; реплики доменов;
  механизм вложений; образец уже сделанного перехода.
- `dimensions_failed`: `shared/src/domain/*` целиком не читался (288 файлов — реестр и есть оглавление);
  `web-admin` и `android-app` не смотрелись — в объёме шага их нет.
