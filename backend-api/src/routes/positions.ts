import { Router, type NextFunction, type Request, type Response } from 'express';

import { hasPermission } from '../auth/permissions.js';
import { PermissionCode } from '../auth/permissions.js';
import { requireAuth, requirePermission, type AuthenticatedRequest } from '../auth/middleware.js';
import {
  createDirectoryPosition,
  deleteDirectoryPosition,
  getDirectoryPosition,
  patchDirectoryPosition,
} from '../services/directoryPositionStrictService.js';

/**
 * Дверь записи должностей в строгую directory_positions (трек B, B5d).
 * Создание — по любому из права masterdata.edit / employees.create / employees.position.edit
 * (карточка сотрудника заводит должность по узким кадровым правам); правка и удаление —
 * только masterdata.edit, как и прежняя EAV-запись position_ref в AdminPage.
 */
export const positionsRouter = Router();
positionsRouter.use(requireAuth);

async function requirePositionCreatePermission(req: Request, res: Response, next: NextFunction) {
  const user = (req as AuthenticatedRequest).user;
  if (!user?.id) return res.status(401).json({ ok: false, error: 'missing user' });
  try {
    for (const code of [PermissionCode.MasterDataEdit, PermissionCode.EmployeesCreate, PermissionCode.EmployeesPositionEdit]) {
      if (await hasPermission(user.id, code)) return next();
    }
    return res.status(403).json({ ok: false, error: 'forbidden' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e) });
  }
}

const editGate = requirePermission(PermissionCode.MasterDataEdit);

function actorOf(req: unknown): { id: string; username: string; role?: string } {
  const user = (req as AuthenticatedRequest).user ?? {};
  return { id: String(user.id ?? ''), username: String(user.username ?? ''), ...(user.role ? { role: String(user.role) } : {}) };
}

positionsRouter.post('/', requirePositionCreatePermission, async (req, res) => {
  const r = await createDirectoryPosition(req.body, actorOf(req));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, existing: r.existing });
});

positionsRouter.get('/:id', async (req, res) => {
  const r = await getDirectoryPosition(String(req.params.id ?? ''));
  if (!r.ok) return res.status(404).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});

positionsRouter.post('/:id/patch', editGate, async (req, res) => {
  const r = await patchDirectoryPosition(String(req.params.id ?? ''), req.body);
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row, changed: r.changed });
});

positionsRouter.post('/:id/delete', editGate, async (req, res) => {
  const r = await deleteDirectoryPosition(String(req.params.id ?? ''));
  if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
  return res.json({ ok: true, row: r.row });
});
