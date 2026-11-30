import { apiJson } from './client.js';

export function listClients() {
  return apiJson('/admin/clients', { method: 'GET' });
}

export function updateClient(
  clientId: string,
  args: {
    updatesEnabled?: boolean;
    torrentEnabled?: boolean;
    loggingEnabled?: boolean;
    loggingMode?: 'dev' | 'prod';
  },
) {
  return apiJson(`/admin/clients/${encodeURIComponent(clientId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
}

/**
 * Снять клиента (промт КАРМАНА #287): убрать его след на сервере — запись, курсор
 * синхронизации, статистику работы, диагностику и журнал идемпотентности.
 *
 * Отчёт честный: что снято, что осталось и что сервер убрать не мог (например,
 * локальные материалы машины, если машина не подтвердила уборку).
 */
export function removeClient(clientId: string) {
  return apiJson(`/admin/clients/${encodeURIComponent(clientId)}`, { method: 'DELETE' });
}
