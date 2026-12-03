import { app } from 'electron';
import { existsSync, promises as fsp } from 'node:fs';
import { basename, extname, join } from 'node:path';

/**
 * Логотип завода для окна приветствия (промт КАРМАНА #162; заказ владельца
 * 03.12.2026 — «возьми это лого и сохрани в программе»).
 *
 * Файл владельца лежит в программе: `electron-app/resources/welcome-logo.png`
 * (сборка кладёт его рядом с программой — `extraResources`), а главный процесс
 * читает его и отдаёт окну `data:`-URL. Если файла нет (или его положили
 * вручную) — окно рисует заглушку и не падает: пользователь может положить
 * `welcome-logo.png|svg|jpg` рядом с программой или в папку пользователя.
 *
 * Файл читается через `promises` из `node:fs`: планшетный порт тянет этот модуль в
 * свой бандл (он регистрирует настоящий `ipc/register/settings`), а шим планшета
 * отдаёт только асинхронную поверхность `node:fs` — синхронной там нет.
 */

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function candidateFiles(): string[] {
  const files: string[] = [];
  try {
    for (const name of ['welcome-logo.png', 'welcome-logo.svg', 'welcome-logo.jpg', 'welcome-logo.jpeg']) {
      files.push(join(app.getPath('userData'), name));
    }
  } catch {
    // Папка пользователя недоступна — ищем дальше.
  }
  try {
    if (process.resourcesPath) {
      for (const name of ['welcome-logo.png', 'welcome-logo.svg', 'welcome-logo.jpg', 'welcome-logo.jpeg']) {
        files.push(join(process.resourcesPath, name));
      }
    }
  } catch {
    // Ресурсов сборки нет (планшетный порт).
  }
  try {
    for (const name of ['welcome-logo.png', 'welcome-logo.svg', 'welcome-logo.jpg', 'welcome-logo.jpeg']) {
      files.push(join(app.getAppPath(), 'resources', name));
    }
  } catch {
    // Путь приложения недоступен (планшетный порт).
  }
  return files;
}

export async function readReleaseWelcomeLogo(): Promise<{ dataUrl: string; fileName: string } | null> {
  for (const file of candidateFiles()) {
    try {
      if (!existsSync(file)) continue;
      const data = await fsp.readFile(file);
      if (data.length > MAX_LOGO_BYTES) continue;
      const mime = MIME_BY_EXT[extname(file).toLowerCase()] ?? 'image/png';
      return {
        dataUrl: `data:${mime};base64,${Buffer.from(data).toString('base64')}`,
        fileName: basename(file),
      };
    } catch {
      continue;
    }
  }
  return null;
}
