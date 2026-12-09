// Узкий мост вложений: набор каналов поверх того же REST API, что и на десктопе.
//
// ЗАЧЕМ ОТДЕЛЬНЫЙ ОТ ДЕСКТОПНОГО `register/files.ts`. Десктопный домен вложений
// построен вокруг ПУТЕЙ на диске: файловые диалоги, кэш скачивания, печать через
// offscreen-окно, открытие Проводника. Ни у вкладки браузера, ни у WebView
// планшета этого нет. Поэтому здесь — узкий набор каналов, одинаковый для обеих
// платформ: превью, оригинал, загрузка содержимого, удаление, переименование.
//
// ДОМ ПРАВИЛА. Мост ОДИН на все платформы: и планшет, и веб подключают его
// (перенос 09.12.2026, нить веб-паритета §Этап 2 «Что дальше»: перенос ядра в
// `client-core`). Копия моста в пакете веба означала бы второе «узкое место»
// вложений, которое разошлось бы молча.
//
// ЧТО ПЛАТФОРМЕННО. Откуда берутся БАЙТЫ файла — платформенно: планшет берёт их
// из галереи/камеры (Blob → base64), веб — из хранилища браузера или файлового
// поля. Сам мост работает с содержимым (base64) и едет тем же REST API.
//
// ОБРАЗЕЦ: `android-app/src/core/filesBridge.ts` (планшет) — до переноса тело
// было там единственным.
import { getSession } from '../../../electron-app/src/main/services/authService.js';
import { httpAuthed } from '../../../electron-app/src/main/services/httpClient.js';
import { httpFailureLine } from '../../../electron-app/src/main/services/httpFailureText.js';
import type { IpcContext } from '../../../electron-app/src/main/ipc/ipcContext.js';
import { requirePermOrResult } from '../../../electron-app/src/main/ipc/ipcContext.js';

import { ipcMain } from 'electron';

type FileRefLike = { id: string; name: string; size: number; mime?: string };

/**
 * Проверка обязательного fileId — одно место на все каналы моста.
 *
 * Раньше строка `'fileId is empty'` была написана в четырёх хендлерах: смена
 * формулировки требовала бы правки четырёх мест, а разъехавшаяся формулировка
 * уехала бы оператору в разные каналы («файл не найден» против «fileId is empty»).
 */
function requireFileId(args: { fileId?: string } | undefined): { ok: true; fileId: string } | { ok: false; error: string } {
  const fileId = String(args?.fileId || '').trim();
  if (!fileId) return { ok: false, error: 'fileId is empty' };
  return { ok: true, fileId };
}

/** Проверка обязательного имени файла — одно место на все каналы моста. */
function requireFileName(args: { name?: string } | undefined): { ok: true; name: string } | { ok: false; error: string } {
  const name = String(args?.name || '').trim();
  if (!name) return { ok: false, error: 'имя файла пустое' };
  return { ok: true, name };
}

async function bytesToDataUrl(blob: Blob, fallbackMime: string): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (const byte of buf) binary += String.fromCharCode(byte);
  const mime = blob.type || fallbackMime;
  return `data:${mime};base64,${btoa(binary)}`;
}

/**
 * Подключить узкий мост вложений.
 *
 * Имя — общее для платформ: это МОСТ вложений, а не «мост андроида».
 */
export function registerFilesBridgeIpc(ctx: IpcContext): void {
  const apiBase = () => ctx.mgr.getApiBaseUrl();

  // Превью — тот же эндпойнт, что и на десктопе: сервер отдаёт base64 миниатюры.
  ipcMain.handle('files:preview:get', async (_e, args: { fileId: string }) => {
    const gate = await requirePermOrResult(ctx, 'files.view');
    if (!gate.ok) return gate;
    const id = requireFileId(args);
    if (!id.ok) return id;
    const r = await httpAuthed(ctx.sysDb, apiBase(), `/files/${encodeURIComponent(id.fileId)}/preview`, { method: 'GET' }, { timeoutMs: 30_000 });
    if (!r.ok) return { ok: false, error: `preview ${httpFailureLine(r)}` };
    const p = r.json?.preview as { mime?: string; dataBase64?: string } | null | undefined;
    if (!p?.dataBase64) return { ok: true, dataUrl: null };
    return { ok: true, dataUrl: `data:${String(p.mime || 'image/png')};base64,${p.dataBase64}` };
  });

  // Оригинал. Кэша на диске у планшета нет — тянем в память и отдаём data:URL.
  // Яндекс-файлы качаются по подписанной ссылке напрямую, локальные — потоком
  // с backend'а (там нужен Authorization, поэтому берём токен из сессии; httpAuthed
  // выше уже обновил его при необходимости).
  ipcMain.handle('files:original:get', async (_e, args: { fileId: string }) => {
    const gate = await requirePermOrResult(ctx, 'files.view');
    if (!gate.ok) return gate;
    const id = requireFileId(args);
    if (!id.ok) return id;
    try {
      const metaRes = await httpAuthed(ctx.sysDb, apiBase(), `/files/${encodeURIComponent(id.fileId)}/meta`, { method: 'GET' });
      if (!metaRes.ok) return { ok: false, error: `meta ${httpFailureLine(metaRes)}` };
      const meta = metaRes.json?.file as FileRefLike | undefined;

      const urlRes = await httpAuthed(ctx.sysDb, apiBase(), `/files/${encodeURIComponent(id.fileId)}/url`, { method: 'GET' });
      const directUrl = urlRes.ok ? (urlRes.json?.url as string | null | undefined) : null;
      if (directUrl) {
        const r = await fetch(directUrl);
        if (!r.ok) return { ok: false, error: `download HTTP ${r.status}` };
        return { ok: true, dataUrl: await bytesToDataUrl(await r.blob(), meta?.mime || 'application/octet-stream') };
      }

      const session = await getSession(ctx.sysDb).catch(() => null);
      if (!session?.accessToken) return { ok: false, error: 'нет сессии' };
      const base = String(apiBase()).replace(/\/+$/, '');
      const r = await fetch(`${base}/files/${encodeURIComponent(id.fileId)}`, {
        headers: { Authorization: `Bearer ${session.accessToken}` },
      });
      if (!r.ok) return { ok: false, error: `download HTTP ${r.status}` };
      return { ok: true, dataUrl: await bytesToDataUrl(await r.blob(), meta?.mime || 'application/octet-stream') };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  });

  // Загрузка из Blob: планшет отдаёт содержимое base64 — пути к файлу у него нет.
  // Крупные файлы (>10 МБ) сервер сам уводит в Яндекс.Диск через /files/yandex/init;
  // на планшете такой сценарий пока не нужен — фото с камеры укладываются в лимит.
  ipcMain.handle(
    'files:uploadBlob',
    async (_e, args: { name: string; mime?: string; dataBase64: string; scope?: { ownerType: string; ownerId: string; category: string } }) => {
      const gate = await requirePermOrResult(ctx, 'files.upload');
      if (!gate.ok) return gate;
      const fileName = requireFileName(args);
      if (!fileName.ok) return fileName;
      const dataBase64 = String(args?.dataBase64 || '');
      if (!dataBase64) return { ok: false, error: 'файл пустой' };
      const r = await httpAuthed(
        ctx.sysDb,
        apiBase(),
        '/files/upload',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: fileName.name,
            mime: args?.mime ?? null,
            dataBase64,
            ...(args?.scope ? { scope: args.scope } : {}),
          }),
        },
        { timeoutMs: 120_000 },
      );
      if (!r.ok) return { ok: false, error: `upload ${httpFailureLine(r)}` };
      if (!r.json?.ok || !r.json?.file) return { ok: false, error: 'bad upload response' };
      return { ok: true, file: r.json.file as FileRefLike };
    },
  );

  ipcMain.handle('files:delete', async (_e, args: { fileId: string }) => {
    const gate = await requirePermOrResult(ctx, 'files.delete');
    if (!gate.ok) return gate;
      const id = requireFileId(args);
    if (!id.ok) return id;
    const r = await httpAuthed(ctx.sysDb, apiBase(), `/files/${encodeURIComponent(id.fileId)}`, { method: 'DELETE' });
    if (!r.ok) return { ok: false, error: `delete ${httpFailureLine(r)}` };
    return { ok: true };
  });

  // Переименование файла (владелец 27.11.2026): меняется имя ЗАПИСИ файла на
  // сервере — тот же PATCH, что и на десктопе. Пути на диске планшету не нужны,
  // поэтому это один из каналов, которые работают на нём целиком.
  ipcMain.handle('files:rename', async (_e, args: { fileId: string; name: string }) => {
    const gate = await requirePermOrResult(ctx, 'files.upload');
    if (!gate.ok) return gate;
    const id = requireFileId(args);
    if (!id.ok) return id;
    const fileName = requireFileName(args);
    if (!fileName.ok) return fileName;
    const r = await httpAuthed(ctx.sysDb, apiBase(), `/files/${encodeURIComponent(id.fileId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: fileName.name }),
    });
    if (!r.ok) return { ok: false, error: `rename ${httpFailureLine(r)}` };
    return { ok: true, name: fileName.name };
  });
}
