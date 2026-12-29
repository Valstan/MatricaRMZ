# Глобальная линза: финиш трека B

> Первая линза совета (протокол §5). Вопрос: есть ли **уже готовый** обработчик, который делает это?

## Три строки (ритуал)

**Кандидат.** Механизм «строгий справочник в контракте синка» — `directory_engine_brands`
(`backend-api/drizzle/0083*`, `0102*`), `directory_services` (`backend-api/drizzle/0164_directory_services_mirror.sql`),
`warehouse_locations`; двери записи — `backend-api/src/services/contractStrictService.ts`,
`backend-api/src/services/engineStrictService.ts`; гейт заморозки EAV — `shared/src/domain/eavFreeze.ts`;
публикатор словарей — `backend-api/src/services/sync/dictionarySyncPublisherService.ts`;
владение таблицами — `shared/src/domain/ledgerAuthz.ts:103`; контракт — `shared/src/sync/tables.ts:48-49`.

**Дубль.** Нет второго конвейера «EAV → строгая таблица → синк → реплика»: поиск по реестру
[`docs/GLOBAL_MODULES.md`](../../GLOBAL_MODULES.md) (разделы «Реестр» и «Дубли»), карте
[`docs/CODEBASE_MAP.md`](../../CODEBASE_MAP.md) и `backend-api/src/services/**` дал один механизм.
Копия запрещена сторожем `electron-app/src/main/services/globalModules.guard.test.ts`.

**Действие.** Доработать существующий механизм: новые строгие таблицы — по образцу `directory_services`/`directory_engine_brands`,
двери записи — по образцу `contractStrictService`/`engineStrictService`, заморозка — через `eavFreeze.ts`.
Новый конвейер не нужен.

## Где искали (чтобы «нет» было результатом, а не выводом)

| Источник | Что смотрели | Результат |
|---|---|---|
| `docs/GLOBAL_MODULES.md` | реестр и раздел «Дубли» | готового «универсального строгого справочника» в реестре нет; есть доменные слои (`shared/src/domain/warehouse.ts`, `ledgerAuthz.ts`, `permissions.ts`) |
| `docs/CODEBASE_MAP.md` | домены склада, номенклатуры, синка | перевод EAV→erp расписан по доменам, общего конвейера-объекта нет |
| `backend-api/src/services/**` | двери записи и публикация словарей | две строгие двери (`contractStrictService`, `engineStrictService`) + `dictionarySyncPublisherService` |
| `shared/src/sync/tables.ts`, `registry.ts`, `domain/ledgerAuthz.ts` | контракт синка и владение | `DirectoryServices` в контракте pull-only, владение записано (B5a) |
| `backend-api/drizzle/**` | миграции-образцы | `0083`, `0102`, `0164` — три образца одного приёма |

## Что из этого следует для плана

1. **Не писать новый конвейер.** Каждый следующий справочник — это «таблица по образцу + синк-колонки +
   контракт + владение + реплика клиента + дверь записи + заморозка EAV-кодов».
2. **Не изобретать новую дверь.** Строгая дверь — по образцу двух существующих; общая часть (проверка прав,
   журнал синка, seq) переиспользуется.
3. **Заморозка — один механизм на всех.** Расширяем `FROZEN_EAV_ATTRS` в `shared/src/domain/eavFreeze.ts`,
   а не заводим второй гейт.

## Непокрытое измерение

`dimensions_failed`: **клиентские цепочки миграций реплики** (electron drizzle, `clientSchemaMigrations`,
`android-app/src/db/migrate.ts`, `client-core`) в этом проходе детально не сверялись — в брифе они идут
в зону советника `client` и разведчика по B5b. Причина: объём; к вердикту должно быть названо явно.
