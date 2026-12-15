import { Router, type Request, type Response } from 'express';

import { PermissionCode } from '../auth/permissions.js';
import { requirePermission } from '../auth/middleware.js';
import {
  createProductCard,
  getProductCardStrict,
  listProductCardNumbers,
  listProductCards,
  markProductStage,
  patchProductCardStrict,
} from '../services/productService.js';

/**
 * Изделия (продукция) — REST-дверь новой доменной сущности.
 *
 * Заказ владельца 09.12.2026: редукторы и каркасы заводятся как двигатели и
 * попадают в отчёты по двигателям. У изделия — своя карточка, свои этапы и своя
 * принадлежность (ремфонд или заказ).
 *
 * Права ОТДЕЛЬНЫЕ от движковых (`products.view` / `products.edit`): изделие не
 * должно правиться правом «двигатели» — иначе граница, ради которой всё затевалось,
 * протёк бы обратно через права.
 *
 * Читать изделия может тот, кто видит производство; вести — тот, кто ведёт карточки.
 */
export const productsRouter = Router();

productsRouter.get(
  '/',
  requirePermission(PermissionCode.ProductsView),
  async (_req: Request, res: Response) => {
    const result = await listProductCards();
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

productsRouter.post(
  '/',
  requirePermission(PermissionCode.ProductsEdit),
  async (req: Request, res: Response) => {
    const result = await createProductCard(req.body ?? {}, {
      id: String((req as any).user?.id ?? ''),
      username: String((req as any).user?.username ?? ''),
    });
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

productsRouter.get(
  '/numbers',
  requirePermission(PermissionCode.ProductsView),
  async (_req: Request, res: Response) => {
    const result = await listProductCardNumbers();
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

productsRouter.get(
  '/:productId',
  requirePermission(PermissionCode.ProductsView),
  async (req: Request, res: Response) => {
    const result = await getProductCardStrict(String(req.params.productId ?? ''));
    if (!result.ok) return res.status(404).json(result);
    return res.json(result);
  },
);

productsRouter.patch(
  '/:productId',
  requirePermission(PermissionCode.ProductsEdit),
  async (req: Request, res: Response) => {
    const result = await patchProductCardStrict(
      String(req.params.productId ?? ''),
      req.body ?? {},
      {
        id: String((req as any).user?.id ?? ''),
        username: String((req as any).user?.username ?? ''),
      },
    );
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);

productsRouter.post(
  '/:productId/stage',
  requirePermission(PermissionCode.ProductsEdit),
  async (req: Request, res: Response) => {
    const result = await markProductStage(
      String(req.params.productId ?? ''),
      req.body ?? {},
      {
        id: String((req as any).user?.id ?? ''),
        username: String((req as any).user?.username ?? ''),
      },
    );
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  },
);
