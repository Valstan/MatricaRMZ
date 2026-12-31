import { Router, type NextFunction, type Request, type Response } from 'express';

import { requireAuth, type AuthenticatedRequest } from '../auth/middleware.js';
import {
  createDirectoryDepartment,
  deleteDirectoryDepartment,
  getDirectoryDepartment,
  patchDirectoryDepartment,
} from '../services/directoryDepartmentStrictService.js';

/**
 * Дверь записи подразделений в строгую directory_departments (трек B, B5d).
 * Право то же, что у прежней EAV-записи department в ledgerAuthz: суперадмин.
 */
export const departmentsRouter = Router();
departmentsRouter.use(requireAuth);

function requireSuperadmin(req: Request, res: Response, next: NextFunction) {
  const user = (req as AuthenticatedRequest).user;
  if (!user?.id) return res.status(401).json({ ok: false, error: 'missing user' });
  if (String(user.role ?? '').toLowerCase() !== 'superadmin') return res.status(403).json({ ok: false, error: 'forbidden' });
  return next();
}
departmentsRouter.use(requireSuperadmin);

function actorOf(req: unknown): { id: string; username: string; role?: string } {
  const user = (req as AuthenticatedRequest).user ?? {};
  return { id: String(user.id ?? ''), username: String(user.username ?? ''), ...(user.role ? { role: String(user.role) } : {}) };
}

departmentsRouter.post('/', async (req, res) => {
  const r = await createDirectoryDepartment(req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, existing: r.existing });
});

departmentsRouter.get('/:id', async (req, res) => {
  const r = await getDirectoryDepartment(String(req.params.id ?? ''));
  if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

departmentsRouter.post('/:id/patch', async (req, res) => {
  const r = await patchDirectoryDepartment(String(req.params.id ?? ''), req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, changed: r.changed });
});

departmentsRouter.post('/:id/delete', async (req, res) => {
  const r = await deleteDirectoryDepartment(String(req.params.id ?? ''));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});
