import { Router } from 'express';

import { requireAuth, requirePermission } from '../auth/middleware.js';
import { PermissionCode } from '../auth/permissions.js';
import type { AuthenticatedRequest } from '../auth/middleware.js';
import {
  createDirectoryCategory,
  deleteDirectoryCategory,
  getDirectoryCategory,
  patchDirectoryCategory,
} from '../services/directoryCategoryStrictService.js';

/**
 * Дверь записи категорий в строгую directory_categories (трек B, B5d).
 * Право — то же, что у прежней EAV-записи категории: masterdata.edit.
 */
export const categoriesRouter = Router();
categoriesRouter.use(requireAuth);
categoriesRouter.use(requirePermission(PermissionCode.MasterDataEdit));

function actorOf(req: unknown): { id: string; username: string; role?: string } {
  const user = (req as AuthenticatedRequest).user ?? {};
  return { id: String(user.id ?? ''), username: String(user.username ?? ''), ...(user.role ? { role: String(user.role) } : {}) };
}

categoriesRouter.post('/', async (req, res) => {
  const r = await createDirectoryCategory(req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

categoriesRouter.get('/:id', async (req, res) => {
  const r = await getDirectoryCategory(String(req.params.id ?? ''));
  if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

categoriesRouter.post('/:id/patch', async (req, res) => {
  const r = await patchDirectoryCategory(String(req.params.id ?? ''), req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, changed: r.changed });
});

categoriesRouter.post('/:id/delete', async (req, res) => {
  const r = await deleteDirectoryCategory(String(req.params.id ?? ''), actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});
