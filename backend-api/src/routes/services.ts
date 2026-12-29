import { Router } from 'express';

import { requireAuth, requirePermission, type AuthenticatedRequest } from '../auth/middleware.js';
import { PermissionCode } from '../auth/permissions.js';
import { createServiceStrict, getServiceStrict, patchServiceStrict } from '../services/serviceStrictService.js';

/**
 * Дверь записи услуг в строгую `directory_services` (трек B, B5a-2 подшаг 2b-1).
 * Право — `services.edit`: ровно то, что сегодня требует push EAV-строк типа `service`
 * (`shared/src/domain/ledgerAuthz.ts`). Пути — БЕЗ префикса: роутер монтируется в `app.ts`
 * под `/services` (грабля двойного префикса — `routes/contracts.ts`).
 */
export const servicesRouter = Router();
servicesRouter.use(requireAuth);
servicesRouter.use(requirePermission(PermissionCode.ServicesEdit));

function actorOf(req: unknown): { id: string; username: string; role?: string } {
  const user = (req as AuthenticatedRequest).user ?? {};
  return { id: String(user.id ?? ''), username: String(user.username ?? ''), ...(user.role ? { role: String(user.role) } : {}) };
}

servicesRouter.post('/', async (req, res) => {
  const r = await createServiceStrict(req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

servicesRouter.get('/:id', async (req, res) => {
  const r = await getServiceStrict(String(req.params.id ?? ''));
  if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

servicesRouter.post('/:id/patch', async (req, res) => {
  const r = await patchServiceStrict(String(req.params.id ?? ''), req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, changed: r.changed });
});
