# Печатные формы: документы за правовым гейтом и авторством (промт КАРМАНА #414)

**Ника:** документы печатных форм (создание, отправка, чтение) — серверный гейт по каталогу прав + проверка «я автор» на отправке.
**Находка аудита:** [`F-A11`](../audits/2026-11-29-security-audit-2/findings.md) (medium, rbac-bypass).
**PR:** #2237 (промт КАРМАНА #414), слит squash `8399a605`, CI 10/10 зелёные; промт #414 в архиве КАРМАНА.
**Территория:** `backend-api/src/routes/printForms.ts`, `backend-api/src/services/printFormsService.ts`, тест рядом.
**Не тронуто:** клиент (`electron-app/`), каталог прав (`shared/src/domain/permissions.ts` — только чтение), база и миграции, прод, соседние модули печати (`supply_requests.print`, `work_orders.print`, `erp.documents.*`).

---

## 1. Как это выглядело до правки (замер на старой ревизии)

### Место 1 — маршруты документов без гейта

`backend-api/src/routes/printForms.ts` (до правки): весь раздел под одним `requireAuth`, и ни одного `requirePermission` на документах.

```ts
// printForms.ts:35 — единственный гейт на весь роутер
printFormsRouter.use(requireAuth);
...
// printForms.ts:132 — документы: ни права, ни проверки актора
printFormsRouter.get('/documents', async (req: Request, res: Response) => {
  const actor = actorOf(req);
  const scopeRaw = String(req.query.scope ?? 'inbox');
  const scope = scopeRaw === 'sent' ? 'sent' : scopeRaw === 'drafts' ? 'drafts' : 'inbox';
  const rows = await listPrintDocuments({ actorUsername: actor.username, actorId: actor.id, scope });
  return res.json({ ok: true, rows });
});
```

Шаблоны при этом гейтились сами — локальный хелпер `can(req, PermissionCode.X)` (`printForms.ts:48-56`): чтение — `print_forms.view`, правка и удаление — `print_forms.edit`. То есть разрыв был ровно между шаблонами и документами.

### Место 2 — сервис отправки без проверки владельца

`backend-api/src/services/printFormsService.ts` (до правки): маршрут не передавал актора, сервис проверял только статус.

```ts
// до правки: актора в сервисе нет вообще
export async function sendPrintDocument(
  id: string,
  input: { recipientId?: string | null; recipientUsername: string; note?: string },
): Promise<Result<{ id: string }>> {
  ...
  const rows = await db
    .select({ id: printDocuments.id, status: printDocuments.status })
    .from(printDocuments)
    .where(eq(printDocuments.id, documentId as never))
    .limit(1);
  const row = rows[0];
  if (!row) return { ok: false, error: 'Документ не найден' };
  if (row.status !== 'draft') return { ok: false, error: 'Отправить можно только черновик' };
```

Соседние двери правило знали: `decidePrintDocument` проверяет **получателя**, `deletePrintDocument` — **автора** (`printFormsService.ts:489`: `if (String(row.authorId ?? '') !== String(actor.id ?? ''))`). Правило в коде задумано — просто не доведено до отправки.

### Место 3 — каталог прав, где `print_forms.*` есть, а проверки на маршруте — нет

`shared/src/domain/permissions.ts`:

```ts
PrintFormsView: 'print_forms.view',
PrintFormsEdit: 'print_forms.edit',
```

Оба кода есть в каталоге и в ролях (`print_forms.edit` — в `OPERATOR_ROLE_EDIT` для инженера, технолога, мастера, снабжения, кладовщика, табельщика; `print_forms.view` — в базовой базе всех операторских ролей), клиент их честно проверяет (`electron-app/src/main/ipc/register/printForms.ts` — `requirePermOrResult` на `print_forms.view` / `print_forms.edit`; `electron-app/src/renderer/src/ui/auth/permissions.ts:191-192`). **В бэкенде эти коды не встречались ни разу** — только в шаблонах через локальный `can()`, в документах — нигде.

### Факт из теста на старой ревизии

Тест `backend-api/src/routes/printForms.documentsAuthz.test.ts` (13 тестов) на коде **до** правки: **4 из 13 падали**:

| Тест | Ожидалось | Факт на старой ревизии |
|---|---|---|
| `create[pending]` — роль `pending`, права `{}` | 403 | **200** (документ создан) |
| `send[pending]` — роль `pending`, права `{}` | 403 | **200** (документ отправлен) |
| `send[foreign]` — чужой аккаунт **с правом** | отказ | **200** (чужой документ отправлен) |
| `GET /documents` без `print_forms.view` | 403 | **200** (список отдан) |

Остальные 9 проходили и до правки — это те самые сценарии, которые «не должны сломаться» (автор создаёт и отправляет, получатель принимает и отклоняет, чужой не решает и не удаляет, списки отсекаются по актору).

Замер снят так: правка откатывалась в стек (`git stash push -- <paths>`), тест оставался на месте, прогонялся, правка возвращалась. Факт: **аккаунт без прав создаёт и отправляет документ чужому получателю и получает 200**.

---

## 2. Что стало

### 2.1 Создание документа — серверный гейт `print_forms.edit`

`backend-api/src/routes/printForms.ts:179`:

```ts
printFormsRouter.post('/documents', requirePermission(PermissionCode.PrintFormsEdit), async (req, res) => {
```

Отказ — **403** с телом `{ ok: false, error: 'forbidden' }` (контракт `requirePermission` из `backend-api/src/auth/middleware.ts`, с записью в журнал `server.authz.denied`). Аккаунт с правом — 200 и созданный документ, как раньше.

**Почему именно `print_forms.edit`:** по смыслу каталога создание документа для другого человека — это правка, а не чтение. Клиент уже прячет кнопку «+ Создать документ» без `canEditPrintForms` (`PrintDocumentsPage.tsx`), так что серверный гейт совпадает с клиентным — расхождения «клиент показал, сервер отказал» не появляется. Роли инженера, технолога, мастера, снабжения, кладовщика и табельщика это право имеют, поэтому обычный сценарий «оператор отправил накладную коллеге» не ломается. Право «побольше» (например, административное) отвалило бы этот сценарий.

### 2.2 Отправка — только автор и только с правом

Маршрут (`printForms.ts:213`) получил и право, и актора:

```ts
printFormsRouter.post('/documents/:id/send', requirePermission(PermissionCode.PrintFormsEdit), async (req, res) => {
  ...
  const actor = actorOf(req);
  const result = await sendPrintDocument(String(req.params.id ?? ''), {
    recipientId: parsed.data.recipientId ?? null,
    recipientUsername: parsed.data.recipientUsername,
    note: parsed.data.note ?? '',
    authorId: actor.id,          // ← актор дошёл до сервиса
  });
```

Сервис (`printFormsService.ts:382-411`) теперь берёт `authorId` и сверяет его с автором строки документа — **до** проверки статуса:

```ts
export async function sendPrintDocument(
  id: string,
  input: {
    recipientId?: string | null;
    recipientUsername: string;
    note?: string;
    /** Актор: отправить документ может только его автор. */
    authorId?: string;
  },
): Promise<Result<{ id: string }>> {
  ...
  const rows = await db
    .select({ id: printDocuments.id, status: printDocuments.status, authorId: printDocuments.authorId })
    ...
  if (String(row.authorId ?? '') !== String(input.authorId ?? '')) {
    return { ok: false, error: 'Отправить документ может только его автор' };
  }
```

Отказ по авторству — **400** с `{ ok: false, error: 'Отправить документ может только его автор' }` (текущий контракт `Result` сервиса: `!result.ok` → 400). Отказ по праву — 403 `{ ok: false, error: 'forbidden' }`. Промт допускает «403 или 400 — на твоё усмотрение, но отказ, а не отправка».

### 2.3 Приём и удаление — двери не сузились (п.4 промта)

`POST /print-forms/documents/:id/decide` и `DELETE /print-forms/documents/:id` **намеренно оставлены без новых правовых гейтов**: правило там — владение (получатель решает, автор удаляет). Требование права роли сузило бы рабочую дверь: получателем документа может быть сотрудник, которому право `print_forms.edit` ещё не выдали, и отказать ему в приёме уже отправленного ему документа — значит сломать приёмку. Правило зафиксировано комментариями в коде (`printForms.ts:231-262`) и отдельными тестами.

### 2.4 Чтение раздела — `print_forms.view`

`GET /print-forms/documents` (`printForms.ts:146`) и `GET /print-forms/documents/incoming-count` (`printForms.ts:155`) закрыты `print_forms.view` — как шаблоны и как клиент (вкладка «Документы и заявки» показывается только при `canViewPrintForms`, `electron-app/src/renderer/src/ui/App.tsx:3222`). **Скоупинг строк не тронут:** входящие — по получателю, отправленные и черновики — по автору; чужие документы не видит ни один список.

---

## 3. Снимок «до/после» — маршруты и успешные сценарии

Снят скриптом на живых маршрутах (до правки и после), файл снимка в репозиторий не попадает.

### Маршруты раздела: 9 → 9, ни один не потерян

```
DELETE /documents/:id          GET  /documents              POST /documents/:id/send
DELETE /templates/:id          GET  /documents/incoming-count  POST /templates
GET  /templates                POST /documents              PUT  /templates
```

### Матрица сценариев

| Сценарий | ДО | ПОСЛЕ | Комментарий |
|---|---|---|---|
| `create[author]` (с правом) | 200 | 200 | обычный сценарий не сломан |
| `create[pending]` (роль `pending`, права `{}`) | **200** | **403** | дыра закрыта |
| `send[author]` (автор с правом) | 200 | 200 | отправка работает как раньше |
| `send[foreign]` (чужой, но с правом) | **200** | **400** | отправлять чужие нельзя |
| `send[pending]` (без прав) | **200** | **403** | дыра закрыта |
| `decide[recipient]` (приём) | 200 | 200 | получатель по-прежнему решает |
| `decide[foreign]` (чужой) | 400 | 400 | чужие не решают |
| `delete[author]` (удаление своего) | 200 | 200 | автор по-прежнему удаляет своё |
| `delete[foreign]` (чужой) | 400 | 400 | чужие не удаляют |
| `list/count[author]` | 200 | 200 | видит свои |
| `list/count[recipient]` | 200 | 200 | видит свои входящие |
| `list/count[foreign]` | 200 | 200 | чужих не видит (список пуст) |
| `list/count[pending]` | **200** | **403** | чтение раздела закрыто |

**Ни один рабочий сценарий не потерял успех.** Изменились только те, что были дырой.

---

## 4. Тест

`backend-api/src/routes/printForms.documentsAuthz.test.ts` — **13 тестов** на маршрутах (по образцу `reports.exportGuard.test.ts` и `ledger.rowHistoryPrivacy.test.ts`).

Акты: `AUTHOR` (view + edit), `RECIPIENT` (view), `FOREIGN` (view + edit, не автор), `PENDING` (роль `pending`, права `{}`). Подменены БД (интерпретатор where-условий drizzle по `queryChunks`), `hasPermission`, `verifyAccessToken`, `getEmployeeAuthById`, `normalizeRole`, `recordRestAuthzDenial`.

Покрытие:

- аккаунт без прав (включая `pending`) **не может создать** документ (403);
- аккаунт без прав **не может отправить** (403);
- чужой аккаунт **с правом** не может отправить чужой документ (отказ, текст содержит «автор»);
- автор с правом создаёт и отправляет;
- получатель по-прежнему принимает и отклоняет, чужой — не решает;
- автор удаляет свой документ, чужой — нет;
- приём и удаление остаются по владению и **без** требования права роли (дверь не сужена);
- списки и счётчик отдают только своё;
- чтение раздела закрыто без `print_forms.view`;
- набор маршрутов раздела не изменился.

**Тест падает на непочиненном коде:** 4 из 13 (см. §1).

---

## 5. Остальные разрывы «клиент проверяет, сервер нет» (п.5 промта)

Скан по всем **88** правам каталога `shared/src/domain/permissions.ts`: код, который клиент проверяет, но который **нигде** не встречается в бэкенде, — **0**. Все 88 прав серверу известны. Ниже — ручная проверка кандидатов, где клиентский код есть, а серверная дверь одна на все случаи (то есть различие в **гранулярности**, а не в отсутствии гейта). Это перечень остатка, а не часть этой правки.

| Право/коды | Что на сервере | Разрыв |
|---|---|---|
| `work_orders.revert` | Код есть в каталоге и ролях, но клиентский флаг `canRevertWorkOrders` в UI **не используется** (только объявление в `permissions.ts` и заглушка `App.tsx:3171`) ⇒ фактически мёртвое право. Серверная дверь стороно — `POST /warehouse/documents/:id/reverse` под `PermissionCode.MovementsRevert` (`routes/warehouse.ts:1114`) | право объявлено, но не используется; гейта на самом коде `work_orders.revert` нет |
| `engines.disassemble_confirm` | Клиентский флаг `canConfirmEngineDisassemble` передаётся в `EngineDetailsPage`, но разборка двигателя заморожена (`FEATURE_ENGINE_DISMANTLE`, `EngineDetailsPage.tsx:44-50`). Реальная дверь — `POST /warehouse/defects/conduct` под `PermissionCode.ErpDocumentsPost` (`routes/warehouse.ts:1162`); клиентский IPC `warehouse:defects:conduct` тоже под `erp.documents.post` | клиентский код права не проверяется ни там, где проверяется аналогичное право клиента |
| `supply_requests.view/create/edit/sign/director_approve/accept/fulfill/print` | Клиентские IPC (`electron-app/src/main/ipc/register/supplyRequests.ts`) эти коды проверяют, но серверная заявка идёт через ledger-push: `shared/src/domain/ledgerAuthz.ts:254` (`OPERATION_TYPE_REQUIREMENT.supply_request` → `PermissionCode.SupplyRequestsEdit`) ⇒ на сервере гейтится только `supply_requests.edit`, остальные коды не различаются. Данные заявок живут в клиентской локальной БД (`operations` с `syncStatus: 'pending'`) — серверный push и есть единственная серверная дверь | **гранулярность**: 7 кодов клиента сводятся к одному серверному |
| `parts.create/delete` | Клиент проверяет (`register/parts.ts`), но серверный REST `/parts/*` выведен из эксплуатации (410 Gone, `routes/parts.ts:8-38`); живая запись деталей идёт через ledger-push, где на тип `part` требуется `PermissionCode.PartsEdit` (`ledgerAuthz.ts:212`) | сервер не различает create/edit/delete |
| `reports.print`, `timesheet.print`, `work_orders.print`, `supply_requests.print` | Печать — чтение/выгрузка, а не запись; серверных дверей записи по этим кодам нет | **не разрыв**: правила «клиент проверяет, сервер нет» здесь нет |
| `parts.files.*`, `erp.cards.*` и пр. | Клиентом не упоминаются вовсе | не релевантны |

**Вывод:** аналогичной по масштабу дыры (полное отсутствие серверного гейта, как в F-A11) в каталоге больше не осталось — остались расхождения гранулярности (несколько клиентских кодов сводятся к одной серверной двери) и одно мёртвое право. Это отдельные правки со своим объёмом; в эту нитку они не входят.

---

## 6. Осознанно отложенное

- **Валидация получателя** (существует ли получатель и активен ли он — иначе документ уйдёт «в никуда» и останется в отправленных навсегда) — **не сделана**. Промт называет это отдельной мелочью и запрещает превращать в отдельную фичу; в эту нитку не входит.
- Остальные разрывы гранулярности из §5 — под отдельные нитки.

---

## 7. Гейт

| Команда | Результат |
|---|---|
| `corepack pnpm -r typecheck` | зелёный |
| `corepack pnpm -F @matricarmz/electron-app typecheck:test` | зелёный |
| `corepack pnpm -r lint` | зелёный |
| `corepack pnpm -F @matricarmz/backend-api test` | зелёный: **221 test files / 1855 tests passed**, новый тест 13/13 |
| `corepack pnpm -r --workspace-concurrency=1 test` | зелёный |
