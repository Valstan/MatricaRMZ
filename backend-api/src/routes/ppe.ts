import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import { requireAuth, requirePermission } from '../auth/middleware.js';
import { PermissionCode } from '../auth/permissions.js';
import { getIdempotentCommandResult, saveIdempotentCommandResult } from '../services/commandIdempotencyService.js';
import {
  assignCardNorms,
  closeCollective,
  closePpeCard,
  createNormSetFromCard,
  createPpeAbsence,
  createPpeGroup,
  deletePpeAbsence,
  deletePpeGroup,
  distributeCollective,
  getPpeCard,
  getPpeCollective,
  getPpeGroupMembers,
  getPpeGroupNorms,
  getPpeNormSet,
  issueDutyPpe,
  issuePpe,
  listPpeAbsences,
  listPpeCollectives,
  listPpeGroups,
  listPpeNormSets,
  markPpeIssueReturned,
  openCollective,
  openPpeCard,
  resolveEmployeeNormSetIds,
  setPpeGroupMembers,
  setPpeGroupNorms,
  undoPpeIssueReturn,
  upsertPpeNormSet,
} from '../services/ppeService.js';
import { applyPpeImportPreview, previewPpeImport } from '../services/ppeImportService.js';
import { applyPpeStockImport, previewPpeStockImport } from '../services/ppeStockImportService.js';
import { getPpeCardsOverview } from '../services/ppeCardsOverview.js';
import {
  deletePpePrintTemplate,
  getPpeEmployeeCard,
  listCardNormRows,
  listPpeOccupations,
  listPpePrintTemplates,
  resolveNormsByPost,
  savePpePrintTemplate,
  setNormLineWearPeriod,
  updatePpeEmployeeCard,
} from '../services/ppeOrderNormsService.js';
import { shouldRunBackgroundJobs } from '../services/instanceRole.js';
import { kickPpeSyncPublisher } from '../services/sync/ppeSyncPublisherService.js';
import { describeError, logWarn } from '../utils/logger.js';

export const ppeRouter = Router();
ppeRouter.use(requireAuth);

type ReqUser = { id?: string; username?: string; role?: string } | undefined;

function actorOf(req: Request) {
  const user = (req as { user?: ReqUser }).user;
  return {
    id: String(user?.id ?? ''),
    username: String(user?.username ?? 'unknown'),
    role: String(user?.role ?? 'user'),
  };
}

function clientOf(req: Request) {
  const user = (req as { user?: ReqUser }).user;
  return String(req.header('x-client-id') || req.header('x-clientid') || user?.id || 'unknown');
}

async function idempotent<T extends Record<string, unknown>>(
  req: Request,
  res: Response,
  operationId: string,
  commandType: string,
  aggregateId: string,
  run: () => Promise<T & { ok: boolean }>,
): Promise<unknown> {
  if (operationId) {
    const clientId = clientOf(req);
    const cached = await getIdempotentCommandResult({ clientId, clientOperationId: operationId });
    if (cached && cached.ok === true) return res.json(cached);
  }
  const result = await run();
  if (!result.ok) return res.status(400).json(result);
  if (operationId) {
    await saveIdempotentCommandResult({
      clientId: clientOf(req),
      clientOperationId: operationId,
      commandType,
      aggregateId,
      request: req.body as Record<string, unknown>,
      response: result as Record<string, unknown>,
    });
  }
  return res.json(result);
}

ppeRouter.get('/norms', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const parsed = z
    .object({
      postTitle: z.string().trim().min(1).optional(),
      gender: z.enum(['M', 'F']).optional(),
      season: z.enum(['winter', 'summer']).optional(),
      // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
      kind: z.enum(['workwear', 'soap']).optional(),
    })
    .safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await listPpeNormSets({
    ...(parsed.data.postTitle ? { postTitle: parsed.data.postTitle } : {}),
    ...(parsed.data.gender ? { gender: parsed.data.gender } : {}),
    ...(parsed.data.season ? { season: parsed.data.season } : {}),
    ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.get('/norms/:id', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeNormSet(id);
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

/**
 * Срок носки по позиции проставляет кладовщик (решение владельца от 05.11): у годовой
 * нормы («1 шт.», «12 пар») срока в приказе нет, а выводить его из количества нельзя —
 * это разные величины. Срок действует на всех сотрудников профессии (строка нормы
 * принадлежит набору норм профессии), поэтому изменение уходит в журнал синхронизации.
 */
ppeRouter.put('/norm-lines/:id/wear-period', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const parsed = z
    .object({ wearMonths: z.coerce.number().int().positive().nullable() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await setNormLineWearPeriod({ normLineId: id, wearMonths: parsed.data.wearMonths });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/norms', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({
      id: z.string().uuid().optional(),
      name: z.string().trim().min(1),
      postTitle: z.string().trim().min(1).nullable().optional(),
      departmentId: z.string().uuid().nullable().optional(),
      gender: z.enum(['M', 'F']).nullable().optional(),
      season: z.enum(['winter', 'summer']).nullable().optional(),
      isDuty: z.boolean().optional(),
      // Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26).
      kind: z.enum(['workwear', 'soap']).nullable().optional(),
      validFrom: z.coerce.number().int().positive().optional(),
      validTo: z.coerce.number().int().positive().nullable().optional(),
      clientOperationId: z.string().uuid().optional(),
      lines: z
        .array(
          z.object({
            nomenclatureId: z.string().uuid(),
            qty: z.coerce.number().int().positive(),
            // Срок носки может отсутствовать: годовая норма без срока («до износа»).
            wearMonths: z.coerce.number().int().positive().nullable().optional(),
            wearKind: z.string().trim().min(1).max(32).nullable().optional(),
            // Приказная строка позиции: к ней привязаны торговое наименование и
            // сертификат позиции набора (решение владельца 16.11.2026).
            specId: z.string().uuid().nullable().optional(),
            tradeName: z.string().trim().max(200).nullable().optional(),
            certificate: z.string().trim().max(200).nullable().optional(),
          }),
        )
        .min(1),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  return idempotent(
    req,
    res,
    parsed.data.clientOperationId ? String(parsed.data.clientOperationId) : '',
    'ppe_norm_upsert',
    parsed.data.id ?? 'new',
    () =>
      upsertPpeNormSet({
        ...(parsed.data.id ? { id: parsed.data.id } : {}),
        name: parsed.data.name,
        ...(parsed.data.postTitle !== undefined ? { postTitle: parsed.data.postTitle } : {}),
        ...(parsed.data.departmentId !== undefined ? { departmentId: parsed.data.departmentId } : {}),
        ...(parsed.data.gender !== undefined ? { gender: parsed.data.gender } : {}),
        ...(parsed.data.season !== undefined ? { season: parsed.data.season } : {}),
        ...(parsed.data.isDuty !== undefined ? { isDuty: parsed.data.isDuty } : {}),
        ...(parsed.data.kind !== undefined ? { kind: parsed.data.kind } : {}),
        ...(parsed.data.validFrom !== undefined ? { validFrom: parsed.data.validFrom } : {}),
        ...(parsed.data.validTo !== undefined ? { validTo: parsed.data.validTo } : {}),
        lines: parsed.data.lines.map((l) => ({
          nomenclatureId: l.nomenclatureId,
          qty: l.qty,
          wearMonths: l.wearMonths ?? null,
          wearKind: l.wearKind ?? null,
          ...(l.specId !== undefined ? { specId: l.specId } : {}),
          ...(l.tradeName !== undefined ? { tradeName: l.tradeName } : {}),
          ...(l.certificate !== undefined ? { certificate: l.certificate } : {}),
        })),
      }),
  );
});

ppeRouter.post('/cards/open', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({ employeeId: z.string().uuid(), kind: z.enum(['workwear', 'soap']).optional() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await openPpeCard({
    employeeId: parsed.data.employeeId,
    ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.get('/cards/by-employee/:employeeId', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const employeeId = String(req.params.employeeId ?? '').trim();
  if (!employeeId) return res.status(400).json({ ok: false, error: 'employeeId обязателен' });
  const kind = z.enum(['workwear', 'soap']).safeParse(req.query.kind);
  const result = await getPpeCard({
    employeeId,
    ...(kind.success ? { kind: kind.data } : {}),
  });
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

ppeRouter.get('/cards/overview', requirePermission(PermissionCode.ErpDictionaryView), async (_req, res) => {
  const result = await getPpeCardsOverview();
  if (!result.ok) return res.status(500).json(result);
  return res.json(result);
});

ppeRouter.get('/cards/:id', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeCard({ cardId: id });
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

ppeRouter.post('/cards/:id/norms', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  const parsed = z.object({ normSetIds: z.array(z.string().uuid()).min(1) }).safeParse(req.body);
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await assignCardNorms({ cardId: id, normSetIds: parsed.data.normSetIds });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

/**
 * Набор норм заводится прямо из карточки СИЗ — одним действием (промт КАРМАНА #21:
 * «набор норм должен заводиться прямо из карточки СИЗ, без ручной правки приказа — в том
 * числе набор на мыло, которого в приказе сейчас нет»). Набор создаётся и сразу
 * назначается карточке; для вида «мыло» — всем открытым карточкам мыла.
 */
ppeRouter.post('/cards/:id/norm-sets', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const parsed = z
    .object({
      name: z.string().trim().min(1),
      kind: z.enum(['workwear', 'soap']).nullable().optional(),
      postTitle: z.string().trim().min(1).nullable().optional(),
      lines: z
        .array(
          z.object({
            nomenclatureId: z.string().uuid(),
            qty: z.coerce.number().int().positive(),
            wearMonths: z.coerce.number().int().positive().nullable().optional(),
          }),
        )
        .min(1),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await createNormSetFromCard({
    cardId: id,
    name: parsed.data.name,
    ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
    ...(parsed.data.postTitle !== undefined ? { postTitle: parsed.data.postTitle } : {}),
    lines: parsed.data.lines.map((l) => ({
      nomenclatureId: l.nomenclatureId,
      qty: l.qty,
      wearMonths: l.wearMonths ?? null,
    })),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/cards/:id/close', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await closePpeCard({ cardId: id });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

// Выдача создаёт и СРАЗУ проводит stock_issue (один клик в карточке),
// поэтому гейт — по проведению, а не по черновику.
ppeRouter.post('/cards/:id/issue', requirePermission(PermissionCode.ErpDocumentsPost), async (req, res) => {  const id = String(req.params.id ?? '').trim();
  const parsed = z
    .object({
      warehouseId: z.string().min(1),
      docNo: z.string().trim().min(1).optional(),
      clientOperationId: z.string().uuid().optional(),
      lines: z
        .array(
          z.object({
            nomenclatureId: z.string().uuid(),
            qty: z.coerce.number().int().positive(),
          }),
        )
        .min(1),
    })
    .safeParse(req.body);
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  return idempotent(
    req,
    res,
    parsed.data.clientOperationId ? String(parsed.data.clientOperationId) : '',
    'ppe_issue',
    id,
    () =>
      issuePpe({
        cardId: id,
        warehouseId: parsed.data.warehouseId,
        ...(parsed.data.docNo ? { docNo: parsed.data.docNo } : {}),
        lines: parsed.data.lines,
        actor: actorOf(req),
      }),
  );
});

// Возврат СИЗ (миграция 0126): кладовщик отмечает «получил обратно» по строке выдачи.
// Гейт — erp.dictionary.edit (действие по карточке СИЗ), а не erp.documents.post:
// возврата вещи НЕТ складского документа — это учётный след, движение по фонду деталей
// не трогается.
ppeRouter.post(
  '/issue-entries/:id/return',
  requirePermission(PermissionCode.ErpDictionaryEdit),
  async (req, res) => {
    const id = String(req.params.id ?? '').trim();
    const parsed = z
      .object({
        returnedAt: z.coerce.number().int().positive().nullable().optional(),
        wearPercent: z.coerce.number().int().min(0).max(100).nullable().optional(),
      })
      .safeParse(req.body ?? {});
    if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
    if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
    const result = await markPpeIssueReturned({
      entryId: id,
      ...(parsed.data.returnedAt !== undefined ? { returnedAt: parsed.data.returnedAt } : {}),
      ...(parsed.data.wearPercent !== undefined ? { wearPercent: parsed.data.wearPercent } : {}),
      actor: actorOf(req),
    });
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

// Снятие отметки о возврате (кладовщик ошибся). Отметки нет — успех.
ppeRouter.post(
  '/issue-entries/:id/return/undo',
  requirePermission(PermissionCode.ErpDictionaryEdit),
  async (req, res) => {
    const id = String(req.params.id ?? '').trim();
    if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
    const result = await undoPpeIssueReturn({ entryId: id });
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

// ────────────────────────────────────────────────────────────
// Фаза 2: отпуска, группы, транзитивные нормы, импорт Excel/1С.
// ────────────────────────────────────────────────────────────

ppeRouter.get('/absences', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const parsed = z.object({ employeeId: z.string().uuid().optional() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await listPpeAbsences({
    ...(parsed.data.employeeId ? { employeeId: parsed.data.employeeId } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/absences', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({
      employeeId: z.string().uuid(),
      fromMs: z.coerce.number().int().positive(),
      toMs: z.coerce.number().int().positive(),
      kind: z.string().trim().min(1).max(32).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await createPpeAbsence({
    employeeId: parsed.data.employeeId,
    fromMs: parsed.data.fromMs,
    toMs: parsed.data.toMs,
    ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.delete('/absences/:id', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await deletePpeAbsence(id);
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

ppeRouter.get('/groups', requirePermission(PermissionCode.ErpDictionaryView), async (_req, res) => {
  const result = await listPpeGroups();
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/groups', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await createPpeGroup({ name: parsed.data.name });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.delete('/groups/:id', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await deletePpeGroup(id);
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

ppeRouter.get('/groups/:id/members', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeGroupMembers(id);
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.put('/groups/:id/members', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  const parsed = z.object({ employeeIds: z.array(z.string().uuid()).max(5000) }).safeParse(req.body);
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await setPpeGroupMembers({ groupId: id, employeeIds: parsed.data.employeeIds });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.get('/groups/:id/norms', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeGroupNorms(id);
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.put('/groups/:id/norms', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  const parsed = z.object({ normSetIds: z.array(z.string().uuid()).max(500) }).safeParse(req.body);
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await setPpeGroupNorms({ groupId: id, normSetIds: parsed.data.normSetIds });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.get('/employees/:id/norm-sets', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  // Вид карточки: нормы мыла не должны попадать в карточку спецодежды и наоборот.
  const kind = z.enum(['workwear', 'soap']).safeParse(req.query.kind);
  const result = await resolveEmployeeNormSetIds(id, kind.success ? kind.data : null);
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

// ────────────────────────────────────────────────────────────────────────────
// Приказ о СИЗ (Минтруд 767н): профессии, автоподбор норм по должности, личная
// карточка СИЗ по форме приложения №3, шаблоны печатных форм.
// ────────────────────────────────────────────────────────────────────────────

/** Справочник профессий приказа: код пункта приложения → наименование профессии. */
ppeRouter.get('/occupations', requirePermission(PermissionCode.ErpDictionaryView), async (_req, res) => {
  const rows = await listPpeOccupations();
  return res.json({ ok: true, rows });
});

/**
 * Подбор норм по должности сотрудника: профессия → наборы норм (основной и зимний
 * 766н). Возвращает и предупреждение, если профессию опознать не удалось — кладовщик
 * должен видеть, ПОЧЕМУ норма не подобралась.
 */
ppeRouter.get('/norms-by-post', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const parsed = z
    .object({
      postTitle: z.string().min(1),
      gender: z.string().min(1).optional(),
      season: z.string().min(1).optional(),
    })
    .safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await resolveNormsByPost({
    postTitle: parsed.data.postTitle,
    ...(parsed.data.gender ? { gender: parsed.data.gender } : {}),
    ...(parsed.data.season ? { season: parsed.data.season } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

/** Личная карточка СИЗ сотрудника (форма приложения №3) + реквизиты для подстановки. */
ppeRouter.get('/employees/:id/card', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeEmployeeCard(id);
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

/** Правка реквизитов личной карточки (размеры, примечания, подписи). */
ppeRouter.put('/employees/:id/card', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const parsed = z
    .object({
      fullName: z.string().nullable().optional(),
      lastName: z.string().nullable().optional(),
      firstName: z.string().nullable().optional(),
      middleName: z.string().nullable().optional(),
      personnelNo: z.string().nullable().optional(),
      departmentId: z.string().uuid().nullable().optional(),
      departmentName: z.string().nullable().optional(),
      postTitle: z.string().nullable().optional(),
      occupationId: z.string().uuid().nullable().optional(),
      gender: z.enum(['M', 'F']).nullable().optional(),
      height: z.string().nullable().optional(),
      sizeClothes: z.string().nullable().optional(),
      sizeShoes: z.string().nullable().optional(),
      sizeGloves: z.string().nullable().optional(),
      sizeHeadgear: z.string().nullable().optional(),
      sizeRespirator: z.string().nullable().optional(),
      sizeOd: z.string().nullable().optional(),
      sizeHands: z.string().nullable().optional(),
      hireDate: z.number().int().nullable().optional(),
      positionChangedDate: z.number().int().nullable().optional(),
      occupationNotes: z.string().nullable().optional(),
      issuedBy: z.string().nullable().optional(),
      preparedBy: z.string().nullable().optional(),
      preparedAt: z.number().int().nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await updatePpeEmployeeCard(id, parsed.data);
  if (!result.ok) return res.status(400).json(result);
  await kickPpeSyncPublisher().catch(() => undefined);
  return res.json(result);
});

/**
 * Строки нормы для печати личной карточки: наименование СИЗ, пункт приказа, единица
 * измерения и количество на год — четыре колонки формы приложения №3.
 * Это ЧТЕНИЕ, поэтому GET: список наборов норм едет параметром (до 200 id).
 */
ppeRouter.get('/card-norm-rows', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const raw = String(req.query.normSetIds ?? '');
  const normSetIds = raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 200);
  if (normSetIds.length === 0) return res.json({ ok: true, rows: [] });
  const rows = await listCardNormRows(normSetIds);
  return res.json({ ok: true, rows });
});

/** Шаблоны печатных форм: общие и личные. */
ppeRouter.get('/print-templates', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const parsed = z.object({ formKey: z.string().min(1) }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const actor = actorOf(req);
  const rows = await listPpePrintTemplates({ formKey: parsed.data.formKey, ownerId: actor.id });
  return res.json({ ok: true, rows });
});

ppeRouter.put('/print-templates', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({
      id: z.string().uuid().optional(),
      ownerId: z.string().min(1).optional(),
      formKey: z.string().min(1),
      name: z.string().min(1),
      layoutJson: z.string().min(1),
      isDefault: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const actor = actorOf(req);
  const result = await savePpePrintTemplate({
    ...(parsed.data.id ? { id: parsed.data.id } : {}),
    ownerId: parsed.data.ownerId ?? actor.id,
    formKey: parsed.data.formKey,
    name: parsed.data.name,
    layoutJson: parsed.data.layoutJson,
    ...(parsed.data.isDefault !== undefined ? { isDefault: parsed.data.isDefault } : {}),
    updatedBy: actor.username,
  });
  if (!result.ok) return res.status(400).json(result);
  await kickPpeSyncPublisher().catch(() => undefined);
  return res.json(result);
});

ppeRouter.delete('/print-templates/:id', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await deletePpePrintTemplate(id);
  if (!result.ok) return res.status(400).json(result);
  await kickPpeSyncPublisher().catch(() => undefined);
  return res.json(result);
});

// ────────────────────────────────────────────────────────────
// PR-3: коллективная выдача и дежурные.
// ────────────────────────────────────────────────────────────

ppeRouter.get('/collectives', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const parsed = z.object({ departmentId: z.string().uuid().optional() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await listPpeCollectives({
    ...(parsed.data.departmentId ? { departmentId: parsed.data.departmentId } : {}),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.get('/collectives/:id', requirePermission(PermissionCode.ErpDictionaryView), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await getPpeCollective(id);
  if (!result.ok) return res.status(404).json(result);
  return res.json(result);
});

ppeRouter.post('/collectives', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({
      id: z.string().uuid().optional(),
      departmentId: z.string().uuid(),
      warehouseId: z.string().min(1),
      clientOperationId: z.string().uuid().optional(),
      lines: z
        .array(
          z.object({
            employeeId: z.string().uuid(),
            nomenclatureId: z.string().uuid(),
            qty: z.coerce.number().int().positive(),
          }),
        )
        .max(5000)
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  return idempotent(
    req,
    res,
    parsed.data.clientOperationId ? String(parsed.data.clientOperationId) : '',
    'ppe_collective_upsert',
    parsed.data.id ?? 'new',
    () =>
      openCollective({
        ...(parsed.data.id ? { id: parsed.data.id } : {}),
        departmentId: parsed.data.departmentId,
        warehouseId: parsed.data.warehouseId,
        ...(parsed.data.lines ? { lines: parsed.data.lines } : {}),
      }),
  );
});

// «Провести»: черновик → stock_issue на подразделение (агрегат по позициям) +
// персональные следы на тот же документ. Повтор не двоит (documentId на коллективе).
ppeRouter.post('/collectives/:id/distribute', requirePermission(PermissionCode.ErpDocumentsPost), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  const parsed = z
    .object({ docNo: z.string().trim().min(1).optional(), clientOperationId: z.string().uuid().optional() })
    .safeParse(req.body ?? {});
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  return idempotent(
    req,
    res,
    parsed.data.clientOperationId ? String(parsed.data.clientOperationId) : '',
    'ppe_collective_distribute',
    id,
    () =>
      distributeCollective({
        collectiveId: id,
        ...(parsed.data.docNo ? { docNo: parsed.data.docNo } : {}),
        actor: actorOf(req),
      }),
  );
});

// Отмена черновика; проведённая выдача не отменяется — только сторно документа склада.
ppeRouter.post('/collectives/:id/close', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const id = String(req.params.id ?? '').trim();
  if (!id) return res.status(400).json({ ok: false, error: 'id обязателен' });
  const result = await closeCollective(id);
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

// Дежурные: документ расхода на подразделение набора без персональных следов;
// возврат — сторно документа склада (существующая операция).
ppeRouter.post('/duty/issue', requirePermission(PermissionCode.ErpDocumentsPost), async (req, res) => {
  const parsed = z
    .object({
      normSetId: z.string().uuid(),
      warehouseId: z.string().min(1),
      docNo: z.string().trim().min(1).optional(),
      clientOperationId: z.string().uuid().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  return idempotent(
    req,
    res,
    parsed.data.clientOperationId ? String(parsed.data.clientOperationId) : '',
    'ppe_duty_issue',
    parsed.data.normSetId,
    () =>
      issueDutyPpe({
        normSetId: parsed.data.normSetId,
        warehouseId: parsed.data.warehouseId,
        ...(parsed.data.docNo ? { docNo: parsed.data.docNo } : {}),
        actor: actorOf(req),
      }),
  );
});

// Импорт Excel/1С: файл едет base64 в JSON (multipart на бэкенде нет,
// лимит express.json 20мб покрывает выгрузки с запасом; кап сервиса — 10мб).
ppeRouter.post('/import/preview', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({ filename: z.string().trim().min(1).max(256), contentBase64: z.string().min(1) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await previewPpeImport({ filename: parsed.data.filename, contentBase64: parsed.data.contentBase64 });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/import/apply', requirePermission(PermissionCode.ErpDictionaryEdit), async (req, res) => {
  const parsed = z
    .object({ previewId: z.string().min(1), contentBase64: z.string().min(1), dryRun: z.boolean().optional() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await applyPpeImportPreview({
    previewId: parsed.data.previewId,
    contentBase64: parsed.data.contentBase64,
    ...(parsed.data.dryRun === true ? { dryRun: true as const } : {}),
    actor: actorOf(req),
  });
  if (!result.ok) return res.status(400).json(result);
  // Импорт ЗУП заводит сотрудников `pending`, и до журнала их доводит публикатор зеркала.
  // Пинок только с primary (журнал не должен писаться с двух инстансов сразу); на secondary
  // строки догонит ближайший тик. Ждём проход, а не запускаем в фоне: оператор после
  // «Применить» сразу открывает пикеры сотрудников, и клиентский runOnce должен застать
  // строки в журнале. Ошибку глушим в лог — штатный тик остаётся страховкой.
  if (parsed.data.dryRun !== true && shouldRunBackgroundJobs()) {
    await kickPpeSyncPublisher().catch((e) => logWarn('ppe import kick failed', describeError(e)));
  }
  return res.json(result);
});

// Остатки склада СИЗ по отчёту (выгрузка 1С «Остатки товаров»).
// Гейт — `erp.documents.post`: импорт заводит складской документ (корректировку остатка),
// это действие кладовщика со складом — как и проведение выдачи.
ppeRouter.post('/stock-import/preview', requirePermission(PermissionCode.ErpDocumentsPost), async (req, res) => {
  const parsed = z
    .object({ filename: z.string().trim().min(1).max(256), contentBase64: z.string().min(1) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await previewPpeStockImport({ filename: parsed.data.filename, contentBase64: parsed.data.contentBase64 });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});

ppeRouter.post('/stock-import/apply', requirePermission(PermissionCode.ErpDocumentsPost), async (req, res) => {
  const parsed = z
    .object({ previewId: z.string().min(1), contentBase64: z.string().min(1) })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ ok: false, error: parsed.error.flatten() });
  const result = await applyPpeStockImport({
    previewId: parsed.data.previewId,
    contentBase64: parsed.data.contentBase64,
    actor: actorOf(req),
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json(result);
});
