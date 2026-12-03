// Карта отказов БРАУЗЕРА: каналы и домены, которых в вебе нет.
//
// Правило «канал отвечает с причиной» — одно, в `platform/failures.ts`.
// Здесь — только список причин для веба (этап 2, п. 8 плана веб-паритета;
// вердикт совета п. 8).
//
// Отличия от планшетной карты (`android-app/src/core/tabletDomains.ts`):
//   * ПЕЧАТЬ ОТЧЁТОВ В ВЕБЕ ЕСТЬ — решение владельца 03.12.2026: печать
//     браузера интерактивна (диалог печати), её диалог — уже браузерный (этап 5).
//     Значит каналы печати отчётов (`reports:presetPrint`, `reports:customPrint`,
//     `reportsBuilder:print`) в отказ НЕ попадают. На планшете они отказаны:
//     там печать идёт через скрытое окно Electron, которого на планшете нет.
//   * А `files:print` и `files:printWizard` отказаны и здесь: это печать
//     вложений В ФАЙЛ (нужна папка на диске), а не печать через диалог.
//   * PDF БЕЗ ДИАЛОГА в вебе нет (это скрытое окно Electron) — отказ с причиной.
//   * Диска, WIA-сканера, установщика .exe и почты ОС у веба нет — как и у
//     планшета; формулировки причин — свои, про браузер.
//
// Причина обязательна у каждого отказа: «на планшете этого нет» без причины —
// не причина (промт КАРМАНА #142).
import type { PlatformFailureMap } from '../failures.js';

/** Домены, которых в браузере нет целиком. */
export const WEB_DOMAIN_EXCEPTIONS = [
  {
    domain: 'Files',
    // Файлового моста веба (OPFS) в этапе 2 ещё нет — он этап 4.4. До него
    // каналы домена отказывают с причиной, а не молчат.
    channelPrefixes: [
      'files:assemblePdf',
      'files:clipboard:copyImage',
      'files:clipboardRead',
      'files:clipboardText',
      'files:copyToFolder',
      'files:download',
      'files:downloadDir:get',
      'files:downloadDir:pick',
      'files:meta',
      'files:open',
      'files:openObjectDir',
      'files:pick',
      'files:pickText',
      'files:print',
      'files:printWizard',
      'files:progress:list',
      'files:registerDropped',
      'files:revealForShare',
      'files:stageForShare',
      'files:upload',
    ],
    reason:
      'файловый домен построен вокруг путей на диске и файловых диалогов, а в браузере файловой системы нет; файл веба живёт в хранилище браузера (OPFS) и появится с файловым мостом этапа 4.4',
  },
  {
    domain: 'Scanner',
    channelPrefixes: ['scan:'],
    reason:
      'в браузере нет сканера: документ сканируется на компьютере, где сканер подключён, и приезжает как обычное вложение',
  },
  {
    domain: 'FileSearch',
    channelPrefixes: ['fileSearch:', 'engine:findExactByNumber', 'engine:characteristics'],
    reason:
      'поиск по своей файловой папке на диске (папки источников, метки, печать картинок) — в браузере файловой системы нет',
  },
  {
    domain: 'Exports',
    channelPrefixes: ['exports:'],
    reason:
      'выгрузка списка/формы в браузере отдаётся файлом, который оператор сохраняет сам, — нативного диалога «Сохранить как» у веба нет',
  },
  {
    domain: 'Backups',
    channelPrefixes: ['backups:'],
    reason:
      'резервная копия — это локальный файл БД на диске плюс режим просмотра бэкапа; в браузере файловой системы нет',
  },
  {
    domain: 'Update',
    channelPrefixes: ['update:'],
    reason:
      'канал обновления ставит инсталлятор .exe на Windows-машину; в браузере обновление приходит по сети сервера, ставить нечего',
  },
  {
    domain: 'ClientOps',
    channelPrefixes: ['clientOps:'],
    reason:
      'скрипты обслуживания Windows-машины (PowerShell, антивирус, брандмауэр) — в браузере запускать нечего, архива со скриптами в сборке тоже нет',
  },
  {
    domain: 'Mail',
    channelPrefixes: ['mail:'],
    reason:
      'письмо готовится файлом-вложением на диске и открывается почтовой программой ОС; в браузере почтовой программы нет',
  },
  {
    domain: 'E2eKeys',
    channelPrefixes: ['e2e:'],
    reason: 'ключи e2e-канала синка — служебный канал стенда, оператору не нужен',
  },
  {
    domain: 'PpeOneCExport',
    channelPrefixes: ['ppe:onec:'],
    reason:
      'выгрузка СИЗ в формате 1С идёт через общий модуль выгрузки (файл на диске); в браузере файловой системы нет',
  },
  {
    domain: 'AgentActions',
    channelPrefixes: ['agentActions:'],
    reason:
      'действия помощника выполняет локальный модуль на машине оператора (его рантайм и именованный канал); в браузере такого модуля нет — вопрос считает сервер, и действий у него нет',
  },
] as const satisfies readonly {
  domain: string;
  channelPrefixes: readonly string[];
  reason: string;
}[];

/** Каналы, зарегистрированные, но в браузере физически невозможные. */
export const WEB_CHANNEL_RULES = [
  {
    channel: 'reports:presetPdf',
    reason:
      'PDF без диалога считается в скрытом окне Electron — в браузере такого окна нет; печать через диалог браузера и выгрузка в CSV/XML доступны',
  },
  {
    channel: 'reports:defectSupplyPdf',
    reason: 'PDF без диалога считается в скрытом окне Electron — в браузере такого окна нет',
  },
  {
    channel: 'reportsBuilder:exportPdf',
    reason:
      'PDF без диалога считается в скрытом окне Electron — в браузере такого окна нет; печать через диалог браузера и выгрузка в HTML/Excel доступны',
  },
  {
    channel: 'tools:exportPdf',
    reason: 'PDF карточки инструмента считается в скрытом окне Electron — в браузере такого окна нет',
  },
  {
    channel: 'chat:export',
    reason:
      'выгрузка переписки пишет файл на диск — в браузере файловой системы нет; переписка видна в чате',
  },
  {
    channel: 'chat:sendFile',
    reason:
      'отправка файла берёт его из локальной папки на диске — в браузере файловой системы нет',
  },
  {
    channel: 'system:clockSync',
    reason:
      'синхронизация часов службой времени Windows (w32tm) — в браузере время приходит от сервера, а не от службы времени машины',
  },
  {
    channel: 'system:openDateTimeSettings',
    reason:
      'открытие настроек даты и времени Windows — в браузере настройки времени — настройки устройства',
  },
  {
    channel: 'app:navigateDeepLink',
    reason:
      'deep-link десктопного клиента (внешний протокол) — в браузере такого протокола нет',
  },
] as const satisfies readonly { channel: string; reason: string }[];

/** Карта отказов браузера целиком. */
export const WEB_FAILURE_MAP: PlatformFailureMap = {
  channels: WEB_CHANNEL_RULES,
  domains: WEB_DOMAIN_EXCEPTIONS,
};
