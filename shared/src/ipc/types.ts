import type { AuthFailureCode } from '../domain/authFailure.js';
import type { ContractKind } from '../domain/contract.js';
import type { EngineKindSource } from '../domain/engineKind.js';
import type { EngineBulkIntakeApplyInput, EngineBulkIntakeApplyResult, EngineBulkIntakePreview } from '../domain/engineBulkIntake.js';
import type { EngineRmzNumberStatus } from '../domain/engineRmzNumber.js';
import type { EngineReservation } from '../domain/engineReservation.js';
import type { GlobalSearchHit, GlobalSearchResponse } from '../domain/globalSearch.js';
import type { PartDimension, PartEngineBrandLink, PartMetadata, PartSpec } from '../domain/part.js';
import type { PpeJournalRow, PpeUndeliveredRow } from '../domain/ppeAcceptance.js';
import type { PpeWearKind } from '../domain/ppe.js';
import type { DuplicateBlockReason } from '../domain/partsDedup.js';
import type { WorkshopStatsResult } from '../domain/workshopStats.js';
import type { TimesheetCodeDef, TimesheetData, TimesheetHeader } from '../domain/timesheet.js';
import type { UserUiProfile } from '../domain/userUiProfile.js';
import type { UiShellPrefs } from '../domain/uiShellV2.js';
import type { SectionMembership, SectionMembershipSource } from '../domain/sectionAccess.js';
import type { SupportContact } from '../domain/supportContact.js';
import type { ServicePriceHistoryDto, ServicePriceOrderDto } from '../domain/servicePriceOrders.js';
import type { WorkSheetRow, WorkSheetType } from '../domain/workSheets.js';
import type { ContractPayments } from '../domain/payments.js';
import type { MenuTabId } from '../domain/uiSections.js';
import type { ScrapCriterionPartInfo } from '../domain/scrapCriterion.js';
import type {
  ScanActual,
  ScanCapabilities,
  ScanDeviceState,
  ScanProgressEvent,
  ScanSettings,
} from '../domain/scanDocument.js';
import type { StuckPendingSummary } from '../domain/stuckPending.js';
import type { PendingExportSummary } from '../domain/pendingExport.js';
import type {
  ProductionProgramDto,
  ProductionProgramLineDraftDto,
  ProductionProgramLineDto,
  ProductionProgramPatchDto,
  ProductionProgramSaveDto,
} from '../domain/productionProgram.js';
import type { ProductionProgramSignatureTemplate } from '../domain/productionProgramSignatureTemplate.js';
import type { EngineReclamationDto } from '../domain/engineReclamations.js';
import type { EngineVisitRecord } from '../domain/engineVisitRecords.js';
import type { PartInstanceEventRecord, PartInstanceRecord } from '../domain/partInstances.js';
import type { AssemblyLineRecord } from '../domain/assemblyLines.js';
import type {
  PartLotMovementRecord,
  PartLotRecord,
  PartLotReportRow,
} from '../domain/partLots.js';
import type { ChildDto, ChildSaveDto } from '../domain/children.js';
import type {
  GiftRecordDto,
  GiftRecordSaveDto,
  OrgEventDto,
  OrgEventSaveDto,
} from '../domain/orgGifts.js';
import type { FileSearchResult, FileSearchSource } from '../domain/fileSearch.js';
import type { FileSearchFolderResult, FileSearchFolderSearchScope, FileSearchFolderSource } from '../domain/fileSearchFolders.js';
import type { FolderIndexProgress } from '../domain/fileSearchFolderIndex.js';
import type { FileSearchEngineSuggestion } from '../domain/fileSearchEngineSuggest.js';
import type { EnginePhotoCollectReport } from '../domain/enginePhotoCollect.js';
import type { EngineDataImportProgress, EngineDataImportQuestion, EngineDataImportReport } from '../domain/engineDataImport.js';
import type { SearchProgressEvent } from '../domain/searchProgress.js';
import type { PrintTemplateRow } from '../domain/printTemplate.js';
import type { PrintDocumentDto } from '../domain/printDocuments.js';
import type { FeatureMapViewNode } from '../domain/featureMap.js';

/** Избранные разделы оператора (левая колонка оболочки). Локально, per-user scope. */
export type SectionFavoritesResult = { ok: true; ids: MenuTabId[] } | { ok: false; error: string };

/**
 * Карта функций: узлы с названиями (каноническими и правками владельца), откуда
 * прочитали и почему карты нет (пустое состояние — не ошибка).
 */
export type FeatureMapListResult =
  | {
      ok: true;
      nodes: FeatureMapViewNode[];
      /** Путь к файлу карты (null — файла нет). */
      source: string | null;
      /** Почему карты нет; null — карта есть. */
      emptyReason: string | null;
    }
  | { ok: false; error: string };

/** Правка названия владельцем: пустое название — вернуть каноническое. */
export type FeatureMapTitleResult =
  | { ok: true; nodes: FeatureMapViewNode[] }
  | { ok: false; error: string };
/** Набор деталей-критериев утиля и сухой прогон по ним. */
export type ScrapCriterionListResult =
  | { ok: true; parts: ScrapCriterionPartInfo[] }
  | { ok: false; error: string };

export type ScrapCriterionSeedResult =
  | { ok: true; parts: ScrapCriterionPartInfo[]; skipped?: 'already-seeded' }
  | { ok: false; error: string };

export type ScrapCriterionStateResult =
  | { ok: true; enabled: boolean; partId: string | null; name: string; engines: number; lines: number }
  | { ok: false; error: string };

export type ScrapCriterionImpactResult =
  | { ok: true; parts: ScrapCriterionPartInfo[]; engines: number; lines: number }
  | { ok: false; error: string };


/** Строка контрагента строгой реплики/двери — snake_case, как отдаёт сервер. */
export type CounterpartyStrictRow = {
  id: string;
  name: string;
  short_name: string | null;
  inn: string | null;
  kpp: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  /** Ручной вид двигателя по умолчанию для заказчика ('military' | 'civil' | null). */
  engine_kind: string | null;
  updated_at: number;
};

/** Строка договора строгой реплики/двери — snake_case, как отдаёт сервер. */
export type ContractStrictRow = {
  id: string;
  number: string | null;
  internal_number: string | null;
  goz_name: string | null;
  goz_igk: string | null;
  goz_separate_account_number: string | null;
  goz_separate_account_bank: string | null;
  goz_separate_account: string | null;
  signed_at: number | null;
  due_at: number | null;
  customer_id: string | null;
  comment: string | null;
  sections_json: string | null;
  execution_parts_json: string | null;
  updated_at: number;
};

/**
 * Строка договора в СПИСКЕ: то же, плюс зеркало платежей (`payments_json`) — список
 * считает по нём горящие двигатели, а зеркало в карточке эту строку не отдаёт.
 */
export type ContractStrictListRow = ContractStrictRow & {
  payments_json: string | null;
};
import type { RepairStageRow, RepairStageTemplate, SaveRepairStageInput, SaveRepairStageResult } from '../domain/repairStages.js';
import type { WorkSheetDuplicateRef } from '../domain/workSheetDuplicates.js';
import type { ArrivalPlacement } from '../domain/repeatArrival.js';
// Изделия (продукция) — форма строки списка и карточки (заказ владельца 09.12.2026).
import type { ProductItemCard, ProductItemListRow } from '../domain/productItems.js';

// Общие типы IPC (используются и в Electron main, и в renderer).

/** Входящий файл на Верстак: личное сообщение чата с файлом, адресованное мне. */
export type DesktopInboxItem = {
  messageId: string;
  senderUserId: string;
  senderUsername: string;
  fileId: string;
  fileName: string;
  mime: string | null;
  sentAt: number;
};

export type DesktopSendFileResult =
  | { ok: true; messageId: string; fileName: string; fileId?: string }
  | { ok: false; error: string };

/** Архив со скриптами обслуживания, который едет вместе с клиентом. */
export type ClientOpsBundleInfo = {
  fileName: string;
  path: string;
  available: boolean;
  /** Пароль архива — не секрет: он лишь делает архив непрозрачным для антивируса (M94). */
  password: string;
  contents: string[];
  /** Куда клиент распаковывает скрипты перед запуском окна обслуживания. */
  workDir: string;
  /** Можно ли открыть окно в один щелчок: нужен и архив, и Windows. */
  canLaunch: boolean;
};

/** Вкладка окна обслуживания, с которой его открыть. Значения совпадают с -Tab у matrica-ops.ps1. */
export type ClientOpsTab = 'kaspersky' | 'lan' | 'guide';

/**
 * Настройки праздничного оформления «Валентинки» — те, что оператор переключает прямо в
 * «Матрице РМЗ» (заказ владельца 07.12.2026).
 *
 * Значения — из файла самой программы (`%LOCALAPPDATA%\Валентинки\settings.ini`): своего
 * места настроек у клиента нет (ADR-0004, п.4). Клиент пишет в него **его** секциями и
 * **его** ключами.
 */
export type ValentinkiSettings = {
  /** Виджет «Календарь РМЗ» — дата и время в углу экрана. */
  calendarWidget: boolean;
  /** Неоновые нитки по краям экрана. */
  neonEdges: boolean;
  /** Фейерверки — вкл/выкл. */
  fireworks: boolean;
  /** Как часто запускать фейерверки, минут (0 — не запускать). */
  fireworksIntervalMinutes: number;
  /**
   * «Рандомизировать всё»: каждый салют — с новой палитрой, формой вспышки, размером и
   * яркостью. Именно это делает каждый запуск непохожим на предыдущий.
   */
  fireworksRandom: boolean;
  /** Повторять один и тот же салют (противоположно «рандомизировать всё»). */
  fireworksRepeatSame: boolean;
  /**
   * Рисунок мигания неоновой ленты (имя режима из `settings.ini`).
   *
   * У программы их десять плюс «автоматически» (`FestiveModes.Names`); клиент передаёт
   * имя как есть, а разбирает его сцена — там же, где рисуется лента.
   */
  neonMode: string;
  /** Длительность салюта, секунд (`[festive] fwduration`). */
  fireworksDurationSeconds: number;
  /** Темп: взрывов в секунду (`[festive] fwtempo`). */
  fireworksTempo: number;
  /** Размер взрыва: 0 — мелкий, 1 — обычный, 2 — крупный, 3 — случайный (`[festive] fwsize`). */
  fireworksSize: number;
  /** Палитра: 0 — тёплые, 1 — холодные, 2 — праздничные (`[festive] fwpalette`). */
  fireworksPalette: number;
  /** Тип вспышки: 0 — кольцо, 1 — сфера, 2 — ива, 3 — осколки (`[festive] fwtype`). */
  fireworksType: number;
  /** Яркость салюта, 0.4…1.5 (`[festive] fwbrightness`, в файле — проценты). */
  fireworksBrightness: number;
};

/**
 * Внешний вид виджета «Календарь РМЗ» — секция `[widget]` файла программы.
 *
 * Тип живёт в `shared`, потому что его читают и главный процесс (разбор файла настроек),
 * и сцена оверлея (рисование виджета). Раньше он был объявлен в main-модуле, и сцене пришлось
 * бы заводить свой такой же список — с разъездом полей.
 */
export type ValentinkiWidgetAppearance = {
  /** Имя шрифта. */
  font: string;
  /** 2 — столбик из трёх этажей; 1 — одна строка. */
  variant: 1 | 2;
  /** Целевая ширина текста времени в столбике, px. */
  width: number;
  /** Кегль одной строки, pt. */
  size: number;
  /** Жирность дня недели и даты; время в столбике жирное всегда. */
  bold: boolean;
  /** Общий цвет — резерв, когда цвет этажа пуст или невалиден. */
  fg: string;
  /** Этаж 1 — день недели. */
  fg1: string;
  /** Этаж 2 — время. */
  fg2: string;
  /** Этаж 3 — дата. */
  fg3: string;
};

/**
 * Решение оператора по отдельной программе «Валентинки» (переход на натив, фаза 3 порта).
 *
 * `replace` — отдельная программа заменена нативной: её процессы, папка и автозапуск сняты,
 *   оформление ведёт нативный оверлей.
 * `keep` — отдельная программа оставлена: оформление ведёт она, натив выключен, и в файл
 *   настроек (`settings.ini`) клиент не пишет.
 * `''` — решение ещё не принято. Пока его нет, натив **не включается**: двух источников
 *   оформления на одной машине быть не должно (риск фазы 3 в плане порта).
 */
export type ValentinkiLegacyChoice = '' | 'replace' | 'keep';

/**
 * Что сделал выбор оператора по отдельной программе «Валентинки».
 *
 * Отдельный результат нужен потому, что выбор — это действие с последствиями: при
 * «заменить нативной» клиент снимает процессы, папку и автозапуск старой программы, и
 * оператор должен видеть, что именно произошло (`removed`), а не «готово».
 */
export type ValentinkiLegacyChoiceResult =
  | {
      ok: true;
      /** Принятое решение. */
      choice: Exclude<ValentinkiLegacyChoice, ''>;
      /** Состояние оформления после решения. */
      state: ValentinkiState;
      /** Отдельную программу снесли (при выборе «заменить нативной»). */
      removed: boolean;
      /** Предупреждение, которое должно дожить до экрана. */
      warning?: string | undefined;
    }
  | { ok: false; error: string };

/**
 * Состояние оформления на машине оператора.
 *
 * С 21.12.2026 оформление ведёт **нативный оверлей** клиента: отдельная программа
 * «Валентинки» больше не ставится и не запускается (вырезка контура, фаза 3 порта).
 * Поэтому здесь нет ни поставки, ни версии установленной программы — только состояние
 * нативного оверлея, настройки оформления и судьба отдельной программы на этой машине.
 */
export type ValentinkiState = {
  /** Нативный оверлей поднят. */
  running: boolean;
  /** Оверлей сейчас виден (иначе скрыт — с причиной). */
  visible: boolean;
  /**
   * Почему оверлей скрыт: «ok», «disabled», «screen-locked» или «выключен»,
   * когда окно не поднято вовсе.
   */
  reason: string;
  /** Настройки оформления — из файла самой программы (`settings.ini`). */
  settings: ValentinkiSettings;
  /** Отдельная программа «Валентинки» ещё стоит на машине. */
  legacyInstalled: boolean;
  /** Отдельная программа запущена. */
  legacyRunning: boolean;
  /** Решение оператора по отдельной программе ('' — ещё не принято). */
  legacyChoice: ValentinkiLegacyChoice;
  /**
   * Оформление на этой платформе недоступно — на планшете украшать нечего.
   *
   * Флаг нужен, чтобы клиент НЕ обещал оформления там, где её не будет: общий рендерер
   * показывает планшету те же настройки, что и десктопу, и молчаливое «включится»
   * было бы враньём оператору.
   */
  unavailable: boolean;
  /** Почему недоступно — правда, а не отписка. */
  unavailableReason: string;
};

/**
 * Что сейчас происходит с оформлением — оператор видит это в окне обслуживания.
 *
 * Фаз прежнего контура («preparing», «installing», «launching») больше нет: установщика
 * отдельной программы у клиента не осталось. Остались «проверяю», «снимаю старую
 * программу», «запускаю оверлей» и честная ошибка.
 */
export type ValentinkiPhase = 'checking' | 'removing' | 'starting' | 'done' | 'error';

/**
 * Место и масштаб нативного виджета «Календарь РМЗ» на основном экране.
 *
 * `x` и `y` — левый верхний угол виджета в координатах основного экрана (DIP),
 * `scale` — множитель к базовым размерам из секции `[widget]` файла настроек.
 * Это не настройка праздничного оформления: место и размер оператор задаёт мышью
 * прямо на рабочем столе, поэтому хранит их сам нативный оверлей, а не `settings.ini`.
 */
export type ValentinkiOverlayWidgetLayout = {
  x: number;
  y: number;
  scale: number;
};

/** Что можно включить/выключить из меню виджета «Календарь РМЗ». */
export type ValentinkiOverlayMenuToggleKey = 'calendarWidget' | 'neonEdges' | 'fireworks';

/** Прямоугольник виджета в координатах окна оверлея (DIP). */
export type ValentinkiOverlayBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

/**
 * Состояние сцены оверлея — что рисовать прямо сейчас.
 *
 * Главный процесс читает настройки и раз в секунду отправляет это в сцену; сцена рисует
 * по нему. Тип общий, чтобы главный процесс и сцена не завели по разному копии полей.
 */
export type ValentinkiOverlaySceneState = {
  /** «Календарь РМЗ» включён. */
  clock: boolean;
  /** Внешний вид виджета — секция `[widget]` файла программы. */
  appearance: ValentinkiWidgetAppearance;
  /** Место и масштаб виджета; `null` — умолчание программы (справа над панелью задач). */
  layout: ValentinkiOverlayWidgetLayout | null;
  /** Цвета этажей виджета: цвет этажа → общий `fg` → цвет темы. */
  colors: { floor1: string; floor2: string; floor3: string };
  /** Геометрия экрана: размеры и нижняя граница рабочей области (верх панели задач). */
  geometry: { screenWidth: number; screenHeight: number; workAreaBottom: number };
  /** Неоновая лента: включена ли и каким рисунком мигает. */
  neon: { enabled: boolean; mode: string };
  /** Фейерверки: включены ли и с какими настройками запускается салют. */
  fireworks: {
    enabled: boolean;
    /** Интервал между салютами, минут (0 — не запускать). */
    intervalMinutes: number;
    /** Длительность салюта, с. */
    durationSeconds: number;
    /** Темп: взрывов в секунду. */
    tempo: number;
    /** Размер: 0 — мелкий, 1 —обычный, 2 — крупный, 3 — случайный. */
    size: number;
    /** Палитра: 0 — тёплая, 1 — холодная, 2 — праздничная. */
    palette: number;
    /** Тип вспышки: 0 — кольцо, 1 — сфера, 2 — ива, 3 — осколки. */
    type: number;
    /** Яркость, 0.4…1.5. */
    brightness: number;
    /** «Рандомизировать всё»: тип, палитра, размер и яркость меняются от салюта к салюту. */
    randomizeAll: boolean;
    /** «Повторять один и тот же салют». */
    repeatSame: boolean;
  };
};

export type ValentinkiProgress = {
  phase: ValentinkiPhase;
  /** Что видит оператор — словами, без технического мусора. */
  message: string;
};

/**
 * Что сделал запуск нативного оформления.
 *
 * Отдельного «установил и открыл» больше нет: клиент ничего не ставит — оформление рисует
 * нативный оверлей, который поднимается сам (или по явному действию оператора).
 */
export type ValentinkiLaunchResult =
  | { ok: true; state: ValentinkiState }
  | { ok: false; error: string };

/** Прохождение этапа единого списка (B5): одна запись = один проход с датой. */
export type EngineStageEntry = {
  code: string;
  name: string;
  /** Дата этапа (ms); 0 — без даты, такая запись место в отчёте не определяет. */
  at: number;
  /** Номер прохода: 1 — первый, ≥2 — повторный заход. */
  pass: number;
};

export type EngineListItem = {
  id: string;
  engineNumber?: string;
  /** Внутренний номер из журнала дефектовки ('41'); уникален только в паре с годом. */
  internalNumber?: string;
  /** Год присвоения внутреннего номера (2026) — нумерация сбрасывается ежегодно. */
  internalNumberYear?: number;
  /**
   * Полный номер ('41/26') — денормализация РАДИ ПОИСКА: тир-1 сканирует поля строки,
   * а по отдельным '41' и '2026' запрос «41/26» не собирается (слэш нормализуется в пробел).
   * Считается в listEngines из пары выше, врозь разъехаться не может.
   */
  internalNumberFull?: string;
  /**
   * Сквозной номер карточки (`RMZ451`) из реплики `erp_engine_numbers`: выдаёт сервер,
   * клиент только читает. Пусто, пока карточка не доехала до сервера — номер не выдумываем.
   */
  rmzSeq?: number;
  /** Тот же номер текстом — денормализация ради поиска, как `internalNumberFull`. */
  rmzCode?: string;
  /**
   * Номер карточки ИЗДЕЛИЯ (`ИЗД12`) из реестра `erp_product_card_numbers`: его тоже
   * выдаёт сервер, клиент только читает.
   *
   * Номер лежит в РЕЕСТРЕ, а не в строке карточки (колонки `product_number` у
   * `erp_engine_cards` нет) ⇒ берём по `product_id` (= id карточки). Пусто, пока сервер
   * номер не выдал, — номер не выдумываем (как и RMZ-номер).
   */
  productNumber?: string | null;
  engineBrand?: string;
  engineBrandId?: string;
  /**
   * Вид экземпляра карточки (`product_type`): пусто ⇒ **двигатель** (правило
   * домена `domain/productCard.ts`). Раздел «Двигатели» стал разделом
   * «Продукция» (Э4) — виду нужен и в ступени фильтра, и в колонке списка.
   *
   * Живёт в строгой реплике карточки, а НЕ в EAV (новых кодов атрибутов там
   * нет) ⇒ список берёт его прямо из строки `erp_engine_cards`.
   */
  productType?: string | null;
  /** Наименование изделия (`product_name`) — у изделий и деталей. */
  productName?: string | null;
  /** Позиция номенклатуры экземпляра (`nomenclature_id`). */
  nomenclatureId?: string | null;
  /** Примечание по двигателю (`engine_note` карточки). */
  engineNote?: string;
  customerId?: string;
  customerName?: string;
  contractId?: string;
  contractName?: string;
  contractSectionNumber?: string;
  /**
   * Вид двигателя: ГОЗ или гражданский. Считается по общему правилу
   * `resolveEngineKind` (договор → карточка → контрагент); `null` — вид не задан
   * (в отборе это отдельное значение «Вид не задан», а не молчаливый «ГОЗ»).
   */
  kind?: ContractKind | null;
  /** Откуда взят вид — интерфейсу показывать оператору источник значения. */
  kindSource?: EngineKindSource;
  arrivalDate?: number | null;
  /**
   * Крайний день ремонта (мс): дата поступления на завод плюс срок ремонта ЕГО контракта
   * (`effectiveRepairDays`), у двигателя без договора — общий срок по умолчанию. Считает
   * `listEngines`: срок лежит в секциях контракта, из строки списка его не видно, и каждый
   * потребитель добирал бы его сам. Пусто — нет даты поступления, считать не от чего.
   */
  repairDueDate?: number;
  /** Сколько дней до крайнего дня осталось (минус — просрочка). Пусто, если отсчёта нет: нет даты поступления или ремонт уже закончен. */
  daysLeftForRepair?: number;
  shippingDate?: number | null;
  isScrap?: boolean;
  /** Причина утиля из карточки (attr `scrap_reason`) — колонка отчёта «Двигатели». */
  scrapReason?: string;
  /** Акт комплектности начат: хотя бы одна деталь в списке деталей отмечена «на месте». */
  hasCompletenessAct?: boolean;
  /**
   * Дата осмотра из акта комплектности (`answers.completeness_inspection_date`) — ею
   * датируется этап «Приемка» в отчёте (состав 05.10.2026: kitting_done снесён
   * слиянием в arrival). `hasCompletenessAct` отвечает на другой
   * вопрос — «акт начали заполнять» (хотя бы одна деталь отмечена «на месте»).
   */
  completenessActDate?: number | null;
  /** Акт дефектовки начат: у хотя бы одной детали проставлен утиль или замена. */
  hasDefectAct?: boolean;
  /** Дата дефектовки (attr `defect_date`) — для фильтра по датам. */
  defectDate?: number | null;
  /** Цех, в котором двигатель сейчас (последнее событие истории, иначе attr `workshop_id`). */
  workshopId?: string;
  workshopName?: string;
  /** Последнее событие истории ремонта — «что с двигателем происходило» для ступени списка. */
  lastHistoryAction?: string;
  lastHistoryAt?: number;
  /** Узел последней строки этапа работ (укладка / обкатка / …) и её дата — «где двигатель по этапам работ». */
  lastSheetNode?: string;
  lastSheetAt?: number;
  /** Код вида работ последнего этапа работ — заморожен: по нему «Текущее состояние» узнаёт вид точнее имени. */
  lastSheetTypeCode?: string;
  /**
   * ВСЕ коды этапов единого списка, пройденных двигателем (в порядке линейки, без повторов).
   * Нужны ступени «История»: она спрашивает «проходил ли такой этап», а `lastStageCode`
   * отвечает на другой вопрос — «где двигатель сейчас». Разница видна на двигателе, который
   * дошёл до обкатки и вернулся на сборку: последний этап — сборка, а обкатка тоже была.
   */
  stageCodes?: string[];
  /**
   * Дата последнего прохождения КАЖДОГО этапа (код → ms). Колонка «Дата этапа» показывает
   * по выбранному в фильтре «История» значению, КОГДА двигатель прошёл именно его
   * (решение владельца 12.10.2026): без неё колонка молча показывала бы дату последнего
   * этапа, и вопрос «когда укладывали вал» получал бы ответ про другое событие.
   */
  stageDates?: Record<string, number>;
  /**
   * Каждое прохождение этапа единого списка строкой (B5): код, название, дата, проход.
   * Нужно отчёту «Двигатели на заводе» в режиме «История» — двигатель, прошедший за день
   * сборку и обкатку, показывается в обеих группах (повторы допустимы: работа видна вся,
   * а не одна точка «где сейчас»). `stageCodes`/`lastStageCode` на этот вопрос не отвечают.
   */
  stageEntries?: EngineStageEntry[];
  /** Последний этап единого списка (код/название/дата) — «где двигатель» по нему, а не по узлам (план unified-repair-stages, шаг 6). */
  lastStageCode?: string;
  lastStageName?: string;
  lastStageAt?: number;
  /**
   * Этап САМОЙ строки — когда строка это проход (отчёт «Сейчас на заводе» в режиме
   * «История»/«Этап ремонта»): у прохода свой этап, и его надо отбирать отдельно от
   * последнего этапа двигателя (промт КАРМАНА #181). У обычной строки двигателя поля
   * нет — тогда этап строки = последний этап двигателя.
   */
  rowStageCode?: string;
  /**
   * Номер прохода последнего этапа: 1 — первый, ≥2 — возврат назад по линейке (решение
   * владельца 05.10.2026: в отчётах такие двигатели считаются ОТДЕЛЬНОЙ строкой «Возвраты»).
   * Без него повторный заход неотличим от обычного прохода по тому же коду.
   */
  lastStagePass?: number;
  /**
   * Дата ЛЮБОЙ последней операции по двигателю — акта комплектности, дефектовки, наряда,
   * движения склада, а не только истории ремонта. Тем и отличается от соседей:
   * `lastHistoryAt` и `lastSheetAt` считаются по строкам истории ремонта и этапам работ,
   * и двигатель, по которому вчера провели дефектовку, по ним выглядел бы «без движения».
   * Нужна индикатору срока ремонта: карточка, по которой давно ничего не делали, красным
   * не горит (`COUNTDOWN_STALE_DAYS`) — там не просрочка, а незакрытый учёт.
   */
  lastActivityAt?: number;
  isReclamation?: boolean;
  /** Дата приёмки по рекламации (`reclamation_accepted_date`) — для отбора и статистики по месяцам. */
  reclamationAcceptedDate?: number;
  /**
   * Дата отправки с рекламации (`reclamation_shipped_date`) — «уехал с рекламации».
   * Вместе с приёмкой по рекламации она образует ПОЗДНИЙ источник правды по датам:
   * при рекламации отчёт считает приходом приёмку по рекламации, а отгрузкой — отправку
   * с рекламации (старые даты основного цикла рекламацию не перебивают).
   */
  reclamationShippedDate?: number;
  isRepeatArrival?: boolean;
  isNumberCollision?: boolean;
  /**
   * Место карточки среди заездов своего номера («свежий» / «архивный», N из M). Считает
   * `listEngines` один раз на весь список: роль — свойство ГРУППЫ, из одной строки её не
   * видно, а каждый пикер, пересчитывая её сам, прогонял бы весь парк (~1600) на рендер.
   * Пусто, если заезд единственный.
   */
  arrival?: ArrivalPlacement;
  /** Ф2: живой advisory-резерв — «логин + ФИО» держателя и срок (для бейджа в списке). */
  reservedByLabel?: string;
  reservedByUserId?: string;
  reservedUntil?: number;
  createdAt?: number;
  updatedAt: number;
  syncStatus: string;
  contractSignedAt?: number | null;
  statusFlags?: Partial<Record<StatusCode, boolean>>;
  /** Даты стадий карточки (`status_<code>_date`), только проставленные — «ремонт начат», «отремонтирован», «утиль» в списке и отчётах. */
  statusDates?: Partial<Record<StatusCode, number>>;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};

export type EngineDetails = {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
  attributes: Record<string, unknown>;
  /** Сквозной номер карточки (`RMZ451`); пусто, пока сервер его не выдал. */
  rmzSeq?: number;
  /**
   * Номер карточки изделия (`ИЗД12`) из реестра `erp_product_card_numbers` (Э5.2c);
   * пусто, пока сервер его не выдал. В строке карточки такой колонки нет.
   */
  productNumber?: string | null;
};

/**
 * Строка реестра «Номера РМЗ» (план engine-rmz-numbers-2026-10, PR-4).
 *
 * Один выданный номер = одна карточка; строки реестра не удаляются никогда. Поэтому
 * список — сразу и реестр номеров, и история: удалённая карточка остаётся строкой со
 * статусом `deleted`, актором удаления и причиной. Владелец смотрит сюда на вопрос
 * «кто и почему удалил карточку» — на него не отвечают ни список двигателей (там её уже
 * нет), ни журнал действий (там нет номера и что было в карточке).
 */
export type EngineRmzHistoryItem = {
  /** = id карточки двигателя: ключ реестра, он же ключ открытия карточки. */
  engineId: string;
  seq: number;
  /** Готовый текст номера (`RMZ451`) — собирается `formatEngineRmzNumber`, врозь не разъедется. */
  rmzCode: string;
  status: EngineRmzNumberStatus;
  /** Документный номер карточки; пусто — не заполняли. */
  engineNumber: string;
  /** Внутренний номер парой (`41/26`); пусто — не присваивали. */
  internalNumber: string;
  engineBrand: string;
  arrivalDate: number | null;
  /** Кто завёл карточку (логин из журнала); пусто — журнал актора не сохранил. */
  createdBy: string;
  createdAt: number;
  cardDeletedAt: number | null;
  /** Кто удалил карточку (логин из журнала). */
  cardDeletedBy: string;
  deleteReason: string;
  /** «Что было в карточке» на момент удаления — уже с человеческими подписями. */
  snapshot: Array<{ label: string; value: string }>;
};

export type EntityListItem = {
  id: string;
  typeId: string;
  updatedAt: number;
  syncStatus: string;
  displayName?: string;
  searchText?: string;
  price?: number;
};

export type DuplicateCandidate = {
  id: string;
  displayName: string;
  score: number;
  attributes: Record<string, unknown>;
  /**
   * Класс жёсткого дубля (владелец 22.09.2026: такую запись создавать нельзя, надо
   * перейти в существующую). Отдельно от score: score — одно усреднённое число по
   * имени и артикулу, по нему не восстановить, ЧТО именно совпало. Пусто — лишь похоже.
   */
  blockReason?: DuplicateBlockReason;
};

export type EngineDuplicateCandidate = {
  id: string;
  engineNumber: string;
  engineBrand: string;
  /**
   * Дата заезда, флаги и created — чтобы карточка сложила из себя и кандидатов группу
   * заездов и через `arrivalPlacements` узнала, свежий она заезд или архивный. Без них
   * карточка судила о себе по собственному флагу и звала себя «повторным заездом»,
   * будучи уже архивной (владелец 22.09.2026).
   */
  arrivalDate?: number | null;
  createdAt?: number;
  isRepeatArrival?: boolean;
  isNumberCollision?: boolean;
};

/** Двигатель, уже занявший пару (внутренний номер, год) — показывается как причина отказа. */
export type EngineInternalNumberDuplicate = {
  id: string;
  internalNumber: string;
  internalNumberYear: number;
  engineNumber: string;
  engineBrand: string;
};

/** Ответ операций резерва двигателя (Ф2). `queued` — снятие отложено до появления сети. */
export type EngineReservationResult =
  | { ok: true; reservation: EngineReservation | null; serverNow: number; queued?: boolean }
  | { ok: false; error: string };

/**
 * Proactive engine-number duplicate hint (#317). `exact` = same canonical key
 * (normalizeLookupCompact) — a real duplicate; `similar` = typo/near matches via
 * tiered search, shown only as «похожие», never as exact hits.
 */
export type EngineDuplicateMatches = {
  exact: EngineDuplicateCandidate[];
  similar: EngineDuplicateCandidate[];
};

export type EntityDetails = {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
  attributes: Record<string, unknown>;
};

/** Строгая реплика справочника услуг (`directory_services`): пять полей карточки. */
export type DirectoryServiceReplica = {
  id: string;
  name: string;
  description: string | null;
  unit: string | null;
  price: number | null;
  engineBrandIds: string[];
  updatedAt: number;
};

/** Поля карточки услуги, которые принимает серверная дверь `services.edit` (B5a-2 2b-2b). */
export type DirectoryServiceWriteFields = {
  name?: string;
  description?: string | null;
  unit?: string | null;
  price?: number | null;
  engine_brand_ids?: string[] | null;
};

export type DirectoryServiceSaveArgs = {
  /** Id карточки услуги; без него дверь создаёт новую карточку. */
  id?: string;
  fields: DirectoryServiceWriteFields;
};

export type DirectoryServiceSaveResult =
  | { ok: true; row: DirectoryServiceReplica }
  | { ok: false; error: string };

/** Строка, созданная дверью складского справочника (B5b-2). */
export type WarehouseDictionaryCreatedRow = {
  id: string;
  name: string;
  kind?: string | null;
  shortCode?: string | null;
  code?: string | null;
  reasonClass?: string | null;
  updatedAt?: number;
};

export type WarehouseDictionaryCreateResult =
  | { ok: true; row: WarehouseDictionaryCreatedRow; existing?: boolean }
  | { ok: false; error: string };

export type ToolListItem = {
  id: string;
  toolNumber?: string;
  name?: string;
  serialNumber?: string;
  departmentId?: string | null;
  departmentName?: string | null;
  receivedAt?: number | null;
  retiredAt?: number | null;
  updatedAt: number;
  createdAt: number;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};

export type ToolDetails = {
  id: string;
  typeId: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
  attributes: Record<string, unknown>;
};

export type ToolPropertyListItem = {
  id: string;
  name?: string;
  params?: string;
  updatedAt: number;
  createdAt: number;
};

export type ToolCatalogItem = {
  id: string;
  name?: string;
  updatedAt: number;
  createdAt: number;
};

export type ToolMovementItem = {
  id: string;
  toolId: string;
  movementAt: number;
  mode: 'received' | 'returned';
  employeeId?: string | null;
  confirmed: boolean;
  confirmedById?: string | null;
  comment?: string | null;
  createdAt: number;
  updatedAt: number;
  /** Имя сущности (инструмент / товар), если движение ведётся не только по инструментам. */
  subjectName?: string | null;
};

export type EmployeeListItem = {
  id: string;
  displayName?: string;
  fullName?: string;
  firstName?: string;
  lastName?: string;
  middleName?: string;
  position?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  workshopId?: string | null;
  employmentStatus?: string | null;
  terminationDate?: number | null;
  accessEnabled?: boolean;
  systemRole?: string | null;
  deleteRequestedAt?: number | null;
  deleteRequestedById?: string | null;
  deleteRequestedByUsername?: string | null;
  personnelNumber?: string | null;
  login?: string | null;
  sectionAccess?: Partial<Record<string, 'viewer' | 'editor'>>;
  updatedAt: number;
  attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
};

export type EmployeeAttributeDef = {
  id: string;
  entityTypeId: string;
  code: string;
  name: string;
  dataType: string;
  isRequired: boolean;
  sortOrder: number;
  metaJson: string | null;
};

export type OperationItem = {
  id: string;
  engineEntityId: string;
  operationType: string;
  status: string;
  note: string | null;
  performedAt: number | null;
  performedBy: string | null;
  metaJson: string | null;
  /** Заезд операции (этап A): акт/история принадлежат заезду; null — не привязана. */
  visitId?: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
};

export type AuditItem = {
  id: string;
  actor: string;
  action: string;
  entityId: string | null;
  tableName: string | null;
  payloadJson: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  syncStatus: string;
};

export type AuditAddArgs = {
  // Code-like action, e.g. "ui.supply_request.edit_done"
  action: string;
  // Optional table/entity pointer (for debugging; UI can also encode these into payload).
  entityId?: string | null;
  tableName?: string | null;
  // Optional JSON payload with context (requestNumber, engineNumber, etc.)
  payload?: unknown;
};

export type AuditAddResult = { ok: true } | { ok: false; error: string };

export type SyncRunResult = {
  ok: boolean;
  pushed: number;
  pulled: number;
  serverCursor: number;
  serverLastSeq?: number;
  error?: string;
  /** Строки, отбитые чужим резервом двигателя (Ф2): остаются pending и уедут, когда замок снимут. */
  reservedSkipped?: { count: number; holders: string[] };
  /** Строки, отбитые сервером из-за отсутствия зависимости (напр. операция без двигателя). */
  dependencySkipped?: number;
  /**
   * Постоянно отбитые строки для баннера (09.10.2026): ретрай не поможет, оператор
   * решает — чинить данные или отбросить. Пусто/нет — нечего показывать.
   */
  rejectedRows?: Array<{ table: string; rowId: string; reason: string }>;
  /**
   * Строки, отбитые сервером как устаревшие (`lww_rejected`, безымянный `conflict`
   * старого сервера): на сервере лежит БОЛЕЕ НОВАЯ копия, поэтому клиент снимает
   * `pending` — иначе строка крутится в очереди вечно (промт КАРМАНА #1033, PC76).
   *
   * ЗАЧЕМ ЭТО ПОКАЗЫВАТЬ. Правка оператора при этом ТИХО пропадает: серверная
   * копия приедет pull'ом и затрёт офлайн-правку цеха, а оператор об этом не
   * узнает — «правка теряется без ведоми» (совет веб-паритета, п. 6: «отказ
   * должен быть виден»). Особенно опасно для браузера-писателя: там правка
   * уходит в офлайн-реплику, и её затирание необратимо для пользователя.
   *
   * Пусто/нет — нечего показывать.
   */
  supersededRows?: Array<{ table: string; rowId: string; reason: string }>;
};

export type SyncStatus = {
  state: 'idle' | 'syncing' | 'error';
  lastSyncAt: number | null;
  lastError: string | null;
  /**
   * Причина последнего неуспешного прогона — даже если она офлайн-класса.
   *
   * Зачем отдельно от `lastError`: офлайн-ошибку `lastError` обнуляет (машина не в
   * сети — это не поломка), и в отчёте администратору строка «Ошибка синка» не
   * печаталась вовсе ⇒ администратор получал тревогу без причины (инцидент
   * 26.11.2026, PC20). Здесь причина остаётся всегда.
   */
  lastFailureReason?: string | null;
  lastResult: SyncRunResult | null;
  nextAutoSyncInMs: number | null;
  /**
   * Неотправленные строки, которые висят дольше порога (инцидент 16.11.2026: 617 строк
   * `attribute_values` в pending неделями, и никто об этом не знал). Пусто — проба не
   * выполнилась, «застрявших нет» — это другое утверждение.
   */
  stuckPending?: StuckPendingSummary | null;
  /**
   * Неотправленные данные, выгруженные в файл на машине (после пересборки локальной базы
   * или прерванной полной загрузки). Пока файл лежит — этих данных нет на сервере, и
   * оператор должен об этом знать (жалоба 23.11.2026). Пусто — выгрузок нет.
   */
  pendingExport?: PendingExportSummary | null;
};

export type SyncProgressEvent = {
  mode: 'incremental' | 'force_full_pull';
  state: 'start' | 'progress' | 'done' | 'error';
  startedAt: number;
  elapsedMs: number;
  estimateMs: number | null;
  etaMs: number | null;
  progress: number | null;
  stage?: 'prepare' | 'push' | 'pull' | 'apply' | 'ledger' | 'finalize';
  /** Cold snapshot: UI-критичные таблицы (EAV-ядро + ERP) применены, хвост качается фоном. */
  coreReady?: boolean;
  service?: 'schema' | 'diagnostics' | 'ledger' | 'sync';
  detail?: string;
  table?: string;
  counts?: {
    total?: number;
    batch?: number;
    /** Потабличные счётчики pulled за весь прогон — рендерер пропускает лишние перечитки. */
    tables?: Record<string, number>;
  };
  breakdown?: {
    entityTypes?: Record<string, number>;
  };
  pulled?: number;
  error?: string;
};

export type UpdateCheckResult =
  | { ok: true; updateAvailable: boolean; version?: string; source?: 'github' | 'yandex' | 'lan' | 'torrent' | 'server'; downloadUrl?: string }
  | { ok: false; error: string };

export type UpdateRuntimeState = {
  state: 'idle' | 'checking' | 'downloading' | 'downloaded' | 'error';
  source?: 'github' | 'yandex' | 'lan' | 'torrent';
  version?: string;
  progress?: number;
  message?: string;
  updatedAt: number;
};

export type UpdateResult = { ok: boolean; error?: string };

/** Одна запись сотрудника в группе дублей: показывает и доступ — по нему выбирают основную. */
export type EmployeeDupCandidate = {
  id: string;
  fullName: string;
  login: string | null;
  /** Табельный номер: по нему видно, какая из записей — «настоящая». */
  personnelNumber: string | null;
  systemRole: string | null;
  accessEnabled: boolean | null;
  hasPassword: boolean;
  filledAttrs: number;
  createdAt: number;
};

export type EmployeeDupGroup = { kind: 'exact' | 'similar'; key: string; employees: EmployeeDupCandidate[] };

export type EmployeeDedupeAnalyzeResult =
  | { ok: true; totalEmployees: number; groups: EmployeeDupGroup[] }
  | { ok: false; error: string };

export type EmployeeMergeReport = {
  survivorId: string;
  loserId: string;
  attrsFilled: number;
  protectedSkipped: string[];
  /**
   * НЕ перенесённые непустые поля вторичной карточки — с причиной (промты КАРМАНА
   * #52/#53). Раньше в отчёте был только счётчик, и потеря была невидима.
   *
   * - `protected` — код защищён (логин, пароль, роль, доступ) — переносится отдельно;
   * - `occupied` — у основной этот код уже заполнен (разные значения — конфликт);
   * - `write_failed` — запись отбита, причина в `detail`.
   */
  notTransferred: Array<{ code: string; reason: 'protected' | 'occupied' | 'write_failed'; detail?: string }>;
  userReferencesMoved: boolean;
  clientSettingsRelinked: number;
  /** Сколько ссылок на вторичную запись переведено на основную (в проверке — будет переведено). */
  referencesMoved: number;
  /** Разбивка переведённых ссылок по видам данных: наряды, табели, карточки, комнаты чата. */
  referencesByStore: Array<{ store: string; count: number }>;
  /** Переносы не «один в один»: сложенные доли бригады, снятые дубли, занятые дни табеля. */
  referenceNotes: string[];
  dryRun: boolean;
};

export type EmployeeDedupeMergeResult = { ok: true; report: EmployeeMergeReport } | { ok: false; error: string };

/**
 * Найденный дубль сотрудника: по чему совпало — ФИО или табельный номер.
 *
 * Табельный номер идентифицирует человека (дубль номера — всегда ошибка), а ФИО может
 * совпасть у разных людей (тогда нужен явный выбор оператора, а не молчаливый дубль).
 */
/**
 * Найденный дубль сотрудника — в кратком виде, одинаковом для всех дверей записи.
 */
export type EmployeeDuplicateHit = {
  id: string;
  fullName: string;
  login: string | null;
  personnelNumber: string | null;
  /** Поля ключа, которые расходятся: оператор видит, ЧЕМ карточки отличаются. */
  conflicts?: string[];
};

export type EmployeeDupMatch = {
  id: string;
  fullName: string;
  login: string | null;
  personnelNumber: string | null;
  systemRole: string | null;
  accessEnabled: boolean | null;
  matchedBy: Array<'name' | 'personnel'>;
};

export type EmployeeDedupeCheckResult =
  | { ok: true; matches: EmployeeDupMatch[] }
  | { ok: false; error: string };

/**
 * Отчёт о слиянии НЕСКОЛЬКИХ дублей в одну основную запись (просьба владельца
 * 07.11.2026: «три-четыре дубля сразу»).
 */
/**
 * Расхождение между карточками группы дублей: у карточек ОДНОГО человека разные
 * значения. Пустое поле расхождением не считается — «не заполнено» ≠ «по-разному».
 * Спорный случай решает оператор выбором основной карточки.
 */
export type EmployeeMergeConflict = {
  code: string;
  label: string;
  /** Значение по каждой карточке, где оно заполнено. */
  values: Array<{ cardId: string; value: string }>;
};

export type EmployeeGroupMergeReport = {
  survivorId: string;
  /** Отчёт по каждому слитому дублю, по порядку. */
  merged: Array<{ loserId: string; report: EmployeeMergeReport }>;
  /** Дубль, на котором слияние остановилось (остальные не трогали). */
  failed: { loserId: string; error: string } | null;
  totals: { attrsFilled: number; referencesMoved: number; clientSettingsRelinked: number };
  /** Расхождения между карточками: останутся значения основной записи. */
  conflicts: EmployeeMergeConflict[];
  dryRun: boolean;
};

export type EmployeeDedupeGroupMergeResult =
  | { ok: true; report: EmployeeGroupMergeReport }
  | { ok: false; error: string };

export type AppVersionResult = { ok: true; version: string } | { ok: false; error: string };

export type ReleaseWelcomeGetResult =
  | {
      ok: true;
      shouldShow: boolean;
      currentVersion: string;
      previouslySeenVersion: string | null;
      /**
       * Оформление окна. Считает главный процесс по `clientId` и номеру релиза:
       * у разных машин — разное, у одной машины до следующего обновления — одно и то же.
       * В рендерере своей случайности быть не должно (промт КАРМАНА #162).
       */
      variant: ReleaseWelcomeVariant;
      /**
       * Логотип завода картинкой (`data:`-URL). Файла от владельца пока нет — тогда
       * поля нет, а окно рисует заглушку.
       */
      logoDataUrl?: string;
      welcome?: ReleaseWelcomeContent;
      /**
       * Кому звонить (D-042). Приезжает из настроек экземпляра, а не из кода;
       * пустой контакт означает «блок не показывать», а не «показать пустоту».
       */
      supportContact?: SupportContact;
    }
  | { ok: false; error: string };

export type ReleaseWelcomeAcknowledgeResult =
  | { ok: true; version: string }
  | { ok: false; error: string };

export type ServerHealthResult =
  | { ok: true; url: string; serverOk: boolean; version: string | null; buildDate: string | null }
  | { ok: false; url: string; error: string };

export type DiagnosticsCriticalEventsListResult =
  | { ok: true; events: Array<Record<string, unknown>> }
  | { ok: false; error: string };

export type DiagnosticsCriticalEventDeleteResult =
  | { ok: true; deleted: boolean }
  | { ok: false; error: string };

export type DiagnosticsCriticalEventsClearResult =
  | { ok: true; deleted: number }
  | { ok: false; error: string };

export type IncomingLinkInfo = {
  fromEntityId: string;
  fromEntityTypeId: string;
  fromEntityTypeCode: string;
  fromEntityTypeName: string;
  attributeDefId: string;
  attributeCode: string;
  attributeName: string;
  fromEntityDisplayName: string | null;
};

export type EntityDeleteInfoResult = { ok: true; links: IncomingLinkInfo[] } | { ok: false; error: string };

export type EntityDetachLinksAndDeleteResult = { ok: true; detached: number } | { ok: false; error: string };

export type EntityTypeDeleteInfoResult =
  | { ok: true; type: { id: string; code: string; name: string }; counts: { entities: number; defs: number } }
  | { ok: false; error: string };

export type EntityTypeDeleteResult = { ok: true; deletedEntities: number } | { ok: false; error: string };

export type AttributeDefDeleteInfoResult =
  | { ok: true; def: { id: string; entityTypeId: string; code: string; name: string; dataType: string; metaJson: string | null }; counts: { values: number } }
  | { ok: false; error: string };

export type AttributeDefDeleteResult = { ok: true } | { ok: false; error: string };

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type AuthUserInfo = {
  id: string;
  username: string;
  role: string;
};

export type AuthProfile = {
  id: string;
  login: string;
  role: string;
  fullName: string;
  chatDisplayName?: string | null;
  telegramLogin?: string | null;
  maxLogin?: string | null;
  position: string;
  sectionId: string | null;
  sectionName: string | null;
};

export type AuthStatus = {
  loggedIn: boolean;
  user: AuthUserInfo | null;
  permissions: Record<string, boolean> | null;
};

export type ChatMessageType = 'text' | 'file' | 'deep_link' | 'text_notify';

export type ChatDeepLinkPayload = {
  kind: 'app_link';
  tab:
    | 'history'
    | 'masterdata'
    | 'contracts'
    | 'contract'
    | 'counterparties'
    | 'counterparty'
    | 'changes'
    | 'engines'
    | 'engine_brands'
    | 'engine'
    | 'engine_brand'
    | 'requests'
    | 'request'
    | 'work_orders'
    | 'work_order'
    | 'parts'
    | 'part'
    | 'tools'
    | 'tool'
    | 'tool_properties'
    | 'tool_property'
    | 'employees'
    | 'employee'
    | 'products'
    | 'product'
    | 'services'
    | 'service'
    | 'nomenclature'
    | 'nomenclature_item'
    | 'stock_balances'
    | 'stock_receipts'
    | 'stock_issues'
    | 'stock_transfers'
    | 'stock_documents'
    | 'stock_document'
    | 'stock_inventory'
    | 'reports'
    | 'report_preset'
    | 'custom_reports'
    | 'admin'
    | 'audit'
    | 'notes'
    | 'settings'
    | 'auth';
  engineId?: string | null;
  engineBrandId?: string | null;
  requestId?: string | null;
  partId?: string | null;
  toolId?: string | null;
  toolPropertyId?: string | null;
  contractId?: string | null;
  employeeId?: string | null;
  productId?: string | null;
  serviceId?: string | null;
  counterpartyId?: string | null;
  nomenclatureId?: string | null;
  stockDocumentId?: string | null;
  workOrderId?: string | null;
  reportPresetId?: string | null;
  /** Ярлык шаблона «Моих отчётов» (B8): открывает конструктор сразу на шаблоне. */
  customReportTemplateId?: string | null;
  /** Универсальная ссылка на карточку для персонального избранного. */
  cardKind?: string | null;
  entityId?: string | null;
  breadcrumbs?: string[];
};

export type ChatMessageItem = {
  id: string;
  senderUserId: string;
  senderUsername: string;
  recipientUserId: string | null;
  /** Комната, если сообщение адресовано ей. Общий чат — обе ссылки пусты. */
  roomId?: string | null;
  messageType: ChatMessageType;
  bodyText: string | null;
  payload: unknown | null;
  createdAt: number;
  updatedAt: number;
  /**
   * Когда сообщение прочитали (для СВОИХ сообщений — владелец 08.12.2026: «мне нужно
   * знать именно „прочитано“, когда я отсылаю сообщение… прочитано во столько-то»).
   * null — не прочитано (или прочтение неизвестно: получатель не отметил).
   */
  readAt?: number | null;
  /** Сколько человек прочитало сообщение (комната, общий чат). */
  readByCount?: number | null;
};

/**
 * Найденное сообщение (поиск по беседе и по архиву переписки).
 *
 * `archived` — сообщение старше отсечки архива: в ленте его нет, но в архиве
 * оно есть и ищется (промт КАРМАНА #1015).
 */
export type ChatSearchHit = {
  id: string;
  senderUserId: string;
  senderUsername: string;
  bodyText: string;
  createdAt: number;
  archived: boolean;
};

export type ChatUserItem = {
  id: string;
  username: string;
  chatDisplayName?: string | null;
  role: string;  isActive: boolean;
  lastActivityAt: number | null;
  online: boolean;
};

/** Комната чата: создатель + приглашённые. Кто не приглашён, тот её вовсе не получает. */
export type ChatRoomItem = {
  id: string;
  title: string;
  ownerUserId: string;
  memberIds: string[];
  /** Может ли текущий пользователь править название и состав (создатель — да). */
  canEdit: boolean;
};

export type ChatRoomsListResult = { ok: true; rooms: ChatRoomItem[] } | { ok: false; error: string };
export type ChatRoomSaveResult = { ok: true; id: string } | { ok: false; error: string };

export type ChatUsersListResult = { ok: true; users: ChatUserItem[] } | { ok: false; error: string };
export type ChatListResult = { ok: true; messages: ChatMessageItem[] } | { ok: false; error: string };
export type ChatSendResult = { ok: true; id: string; fileId?: string } | { ok: false; error: string };
export type ChatUnreadCountResult =
  | {
      ok: true;
      total: number;
      global: number;
      byUser: Record<string, number>;
      byRoom?: Record<string, number>;
      /**
       * Время последнего сообщения каждой беседы — по нему список бесед и упорядочен
       * (владелец 08.09.2026). Считается по любому сообщению, включая своё отправленное.
       */
      lastAt?: { global: number; byUser: Record<string, number>; byRoom: Record<string, number> };
      /**
       * Время самого старого непрочитанного сообщения беседы — по нему лента рисует
       * разделитель «непрочитанные сообщения». 0 — непрочитанных нет.
       */
      firstUnreadAt?: { global: number; byUser: Record<string, number>; byRoom: Record<string, number> };
    }
  | { ok: false; error: string };
export type ChatExportResult = { ok: true; path: string } | { ok: false; error: string };
export type ChatDeleteResult = { ok: true } | { ok: false; error: string };

export type NoteListResult = { ok: true; notes: NoteItem[]; shares: NoteShareItem[] } | { ok: false; error: string };
export type NoteUpsertResult = { ok: true; id: string } | { ok: false; error: string };
export type NoteDeleteResult = { ok: true } | { ok: false; error: string };
export type NoteShareResult = { ok: true } | { ok: false; error: string };
export type ErpDictionaryListResult = { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };
export type ErpCardListResult = { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };
export type ErpUpsertResult = { ok: true; id: string } | { ok: false; error: string };
export type ErpDocumentListResult = { ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string };

export type ReportBuilderOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'in'
  | 'is_null'
  | 'not_null';

export type ReportBuilderFilterCondition = {
  kind: 'condition';
  column: string;
  operator: ReportBuilderOperator;
  value?: string | number | boolean | null | Array<string | number | boolean>;
};

export type ReportBuilderFilterGroup = {
  kind: 'group';
  op: 'and' | 'or';
  items: ReportBuilderFilter[];
};

export type ReportBuilderFilter = ReportBuilderFilterCondition | ReportBuilderFilterGroup;

export type ReportBuilderTableRequest = {
  name: string;
  filters?: ReportBuilderFilterGroup | null;
};

export type ReportBuilderPreviewRequest = {
  tables: ReportBuilderTableRequest[];
  limit?: number;
};

export type ReportBuilderColumnMeta = {
  id: string;
  label: string;
  type: 'string' | 'number' | 'boolean' | 'datetime' | 'json';
};

export type ReportBuilderPreviewTable = {
  name: string;
  label: string;
  columns: ReportBuilderColumnMeta[];
  rows: Array<Record<string, unknown>>;
};

export type ReportBuilderPreviewResult =
  | { ok: true; warning?: string | null; tables: ReportBuilderPreviewTable[] }
  | { ok: false; error: string };

export type ReportBuilderExportResult =
  | { ok: true; warning?: string | null; fileName: string; mime: string; contentBase64: string }
  | { ok: false; error: string };

export type AuthLoginResult =
  | { ok: true; accessToken: string; refreshToken: string; user: AuthUserInfo; permissions: Record<string, boolean>; fullName?: string }
  /** `error` — готовая фраза для оператора; `code` решает, показать её модалкой или строкой (`authFailure.ts`). */
  | { ok: false; error: string; code?: AuthFailureCode };

export type AuthLogoutResult = { ok: boolean; error?: string };

export type ChangeRequestRow = {
  id: string;
  status: string;
  tableName: string;
  rowId: string;
  rootEntityId: string | null;
  beforeJson: string | null;
  afterJson: string;
  recordOwnerUserId: string | null;
  recordOwnerUsername: string | null;
  changeAuthorUserId: string;
  changeAuthorUsername: string;
  note: string | null;
  createdAt: number;
  decidedAt: number | null;
  decidedByUserId: string | null;
  decidedByUsername: string | null;
};

export type ChangesListResult = { ok: true; changes: ChangeRequestRow[] } | { ok: false; error: string };
export type ChangeDecisionResult = { ok: true } | { ok: false; error: string };

import type { EngineInventoryRow, RepairChecklistAnswers, RepairChecklistPayload, RepairChecklistTemplate } from '../domain/repairChecklist.js';
import type { EngineActType, EngineActVersionRecord } from '../domain/engineActSnapshot.js';
import type { PartStatusEventPayload } from '../domain/partStatusEvent.js';
import type { RepairFundInstancePayload, RepairFundRequirementVersionRecord } from '../domain/repairFundInstance.js';
import type { EngineRepairPartState } from '../domain/workOrder.js';
import type { SupplyRequestPayload, SupplyRequestStatus } from '../domain/supplyRequest.js';
import type { WorkOrderKind, WorkOrderPayload } from '../domain/workOrder.js';
import type {
  WorkOrderTemplateDto,
  WorkOrderTemplateLine,
  WorkOrderTemplateSummary,
} from '../domain/workOrderTemplate.js';
import type {
  EngineActTemplateDto,
  EngineActTemplatePayload,
  EngineActTemplateSummary,
} from '../domain/engineActTemplate.js';
import type { FileRef } from '../domain/fileStorage.js';
import type { FileTransferProgress } from '../domain/fileTransferProgress.js';
import type { NoteBlock, NoteImportance, NoteItem, NoteShareItem } from '../domain/notes.js';
import type { StatusCode } from '../domain/contract.js';
import type { IncomingReferenceGroup } from '../domain/entityReference.js';
import type { UiControlSettings } from '../domain/uiControl.js';
import type { ReleaseWelcomeContent, ReleaseWelcomeVariant } from '../domain/releaseWelcome.js';
import type { AnalyticsBucket, EngineOutputMetric, EngineOutputResult } from '../domain/analytics.js';
import type {
  ReportPreset1cXmlResult,
  ReportPresetCsvResult,
  ReportPresetFavoritesResult,
  ReportPresetFilterTemplateSaveResult,
  ReportPresetFilterTemplate,
  ReportPresetFilterTemplatesListResult,
  ReportPresetFilters,
  ReportPresetHistoryAddResult,
  ReportPresetHistoryEntry,
  ReportPresetHistoryListResult,
  ReportPresetListResult,
  ReportPresetPdfResult,
  ReportPresetPreviewRequest,
  ReportPresetPreviewResult,
  ReportPresetPrintResult,
  ReportTemplateFavoritesResult,
  FilterTemplateKey,
} from '../domain/reports.js';
import type { ReportCellValue, ReportColumn, ReportTotals } from '../domain/reports.js';
import type { CustomReportAgg, CustomReportGroup, CustomReportSpecV1, CustomReportTemplate } from '../domain/customReport.js';

export type CustomReportSourcesResult =
  | { ok: true; sources: Array<{ presetId: string; title: string }> }
  | { ok: false; error: string };

export type CustomReportRunIpcResult =
  | {
      ok: true;
      title: string;
      subtitle: string;
      sourceTitle: string;
      columns: ReportColumn[];
      sourceColumns: ReportColumn[];
      rows: Record<string, ReportCellValue>[];
      totals: ReportTotals | null;
      groups: CustomReportGroup[] | null;
      groupByLabel: string | null;
      /** Тип колонки разреза: заголовок группы форматируется им же, чем и ячейка. */
      groupByKind: ReportColumn['kind'] | null;
      aggs: Record<string, CustomReportAgg> | null;
      rowCount: number;
      sourceRowCount: number;
      generatedAt: number;
    }
  | { ok: false; error: string };

export type CustomReportCsvResult =
  | { ok: true; csv: string; fileName: string; mime: string }
  | { ok: false; error: string };

export type CustomReportTemplatesResult =
  | { ok: true; templates: CustomReportTemplate[] }
  | { ok: false; error: string };
import type { AiAgentLogRequest, AiAgentLogResponse } from '../domain/aiAgent.js';
import type { RepairNormSetDetails, RepairNormSetInput, RepairNormSetSummary } from '../domain/repairNorm.js';
import type {
  EngineAssemblyBomDetails,
  AssemblyPlanResolution,
  WarehouseBomRelationTypeUsage,
  WarehouseBomRelationSchema,
  EngineAssemblyBomExpandedRow,
  EngineAssemblyBomListItem,
  EngineAssemblyBomUpsertInput,
  EngineInstanceListItem,
  EngineInstanceStatus,
  NomenclatureItemType,
  WarehouseDocumentDetails,
  WarehouseDocumentListItem,
  WarehouseDocumentType,
  WarehouseDocumentUpsertInput,
  WarehouseForecastIncomingFilter,
  WarehouseForecastIncomingRow,
  WarehouseLookups,
  WarehouseMovementListItem,
  WarehouseNomenclatureListItem,
  WarehouseStockListItem,
  WarehouseContractDocumentRow,
} from '../domain/warehouse.js';

/** Operator-built screen (UI builder): strict `ui_screens` table, factory-wide synced. */
export type UiScreenListItem = {
  id: string;
  name: string;
  sectionId: string;
  createdBy: string;
  updatedAt: number;
  /** Whether the CURRENT viewer may edit/delete (editor of the screen's section). */
  canEdit: boolean;
};

export type UiScreenDetails = UiScreenListItem & { specJson: string };

/** Ответ сервера на sync-snapshot; `resolvedId`/`resolvedCode` — если тип нашёлся по коду, а не по id. */
export type MasterdataResyncSnapshot = {
  ok?: boolean;
  error?: string;
  resolvedId?: string;
  resolvedCode?: string;
  [key: string]: unknown;
};

/** Resync «справочник/сотрудники с сервера»: снимок + прогон синхронизации следом. */
export type MasterdataResyncResult =
  | { ok: true; resync: MasterdataResyncSnapshot; sync: SyncRunResult | { ok: false; error: string } }
  | { ok: false; error: string };

/**
 * Режим разбора дублей двигателей (владелец 18.11.2026):
 * - `exact` — реальные дубли: номер двигателя совпадает на 100%;
 * - `similar` — сильно похожие ПАРЫ: карточки совпадают по марке, заказчику и
 *   дате прихода, а отличается номер (опечатка) — плюс, максимум, одно другое
 *   поле. Раньше похожие клеились кластером по транзитивной близости номеров и
 *   выдавали группы по 1478 РАЗНЫХ двигателей одного заказчика.
 */
export type EngineDedupeMode = 'exact' | 'similar';

/** Поля карточки двигателя, по которым показывают расхождение. */
export type EngineDedupeField = 'марка' | 'заказчик' | 'дата прихода' | 'номер';

export type EngineDedupeAnalyzeResult =
  | {
      ok: true;
      /** Режим, по которому считали. */
      mode: EngineDedupeMode;
      totalEngines: number;
      groups: Array<{
        kind: 'exact' | 'similar';
        engines: Array<{
          id: string;
          engineNumber: string;
          engineBrand: string;
          /** Дата прихода (пусто — не заполнена). */
          arrivalDate: string;
          createdAt: number;
          opsCount: number;
        }>;
        /** Какие поля карточек различаются — «заполнено по-разному». */
        diffFields: EngineDedupeField[];
        /** Расстояние между номерами (для similar): 1 — одна правка, 2 — две. */
        numberDistance?: number;
      }>;
      /** Сколько групп найдено всего (показанные могут быть обрезаны потолком). */
      totalGroups: number;
      /** Список обрезан — оператору сказать, что список не весь. */
      truncated: boolean;
    }
  | { ok: false; error: string };

export type EngineDedupeMergeResult =
  | { ok: true; report: { survivorId: string; merged: Array<{ loserId: string; opsRepointed: number; attrsFilled: number }> } }
  | { ok: false; error: string };

export type WarehousePartsDedupeAnalyzeResult =
  | {
      ok: true;
      totalParts: number;
      groups: Array<{
        kind: 'exact' | 'code-collision' | 'fuzzy';
        parts: Array<{
          id: string;
          name: string;
          code: string | null;
          isActive: boolean;
          createdAt: number;
          usage: {
            stockBalances: number;
            stockMovements: number;
            bomLines: number;
            docLines: number;
            brandLinks: number;
            hasNomenclature: boolean;
          };
        }>;
      }>;
    }
  | { ok: false; error: string };

export type WarehousePartsDedupeMergeResult =
  | {
      ok: true;
      report: {
        survivorId: string;
        merged: Array<{
          loserId: string;
          repointed: { stockBalances: number; stockMovements: number; bomLines: number; docLines: number; operations: number };
          bomLinesDropped: number;
          brandLinksAdded: number;
        }>;
        fills: string[];
        conflicts: string[];
      };
    }
  | { ok: false; error: string };

export type MaintenanceEmptyCardsAnalyzeResult =
  | {
      ok: true;
      total: number;
      groups: Array<{
        kind: 'engine' | 'contract' | 'employee' | 'work_order' | 'supply_request';
        label: string;
        rows: Array<{ id: string; kind: string; label: string; createdAt: number }>;
      }>;
    }
  | { ok: false; error: string };

export type MaintenanceEmptyCardsDeleteResult =
  | { ok: true; deleted: number; skipped: Array<{ id: string; reason: string }> }
  | { ok: false; error: string };

/** Черновик карточки (owner-private снимок формы): один на пару (cardType, cardId) на оператора. */
export type CardDraftRecord = {
  id: string;
  cardType: string;
  cardId: string;
  kind: 'recovery' | 'explicit';
  title: string | null;
  payloadJson: string | null;
  baseUpdatedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

/** RBAC #474 M4: заявка админа на изменение пользователя, ждущая решения супер-админа. */
export type UserChangeRequestItem = {
  id: string;
  status: string;
  rowId: string;
  payload: Record<string, unknown> | null;
  beforeJson: string | null;
  changeAuthorUserId: string;
  changeAuthorUsername: string;
  note: string | null;
  createdAt: number;
};

/**
 * Строка клиента парка в админ-консоли (экран «Клиенты» старого веб-админа,
 * перенесён в общий рендерер 15.12.2026).
 */
export type AdminClientRow = {
  clientId?: string;
  lastSeenAt?: number | null;
  lastVersion?: string | null;
  lastUsername?: string | null;
  lastPlatform?: string | null;
  lastIp?: string | null;
  updatesEnabled?: boolean | null;
  torrentEnabled?: boolean | null;
  loggingEnabled?: boolean | null;
  loggingMode?: string | null;
  [key: string]: unknown;
};

/** Ответ диагностической двери: ок — и payload, причина — и текст. */
export type AdminConsoleResult = { ok: boolean; error?: string } & Record<string, unknown>;

export type MatricaApi = {
  ping: () => Promise<{ ok: boolean; ts: number }>;
  app: {
    version: () => Promise<AppVersionResult>;
    /** Подписки/ответы возвращают функцию отписки; preload определяет их всегда. */
    onCloseRequest: (handler: () => void) => () => void;
    respondToCloseRequest: (args: { allowClose: boolean }) => void;
    navigateDeepLink: (link: ChatDeepLinkPayload) => Promise<{ ok: boolean; error?: string }>;
    onDeepLink: (handler: (link: ChatDeepLinkPayload) => void) => () => void;
  };
  search: {
    global: (args: { q: string; limit?: number }) => Promise<GlobalSearchResponse>;
    cardContent: (args: { entityIds: string[]; q: string }) => Promise<
      { ok: true; ids: string[]; cancelled?: boolean } | { ok: false; error: string }
    >;
    // Двигатели по НАБИТОМУ на детали номеру («№ на детали», не сборочный) из списка деталей карточки.
    enginesByStampedNumber: (args: { q: string; limit?: number }) => Promise<
      { ok: true; hits: GlobalSearchHit[] } | { ok: false; error: string }
    >;
    /**
     * Общий прогресс поиска (промт КАРМАНА #166). Один канал на всю программу:
     * подписка одна (`ui/services/searchProgressService.ts`), полоса одна
     * (`ui/components/SearchProgressBar.tsx`).
     */
    onProgress: (handler: (event: SearchProgressEvent) => void) => () => void;
    /** Отменить поиск: работа прекращается, отдаётся частичный результат. */
    cancel: (args: { searchId: string }) => Promise<{ ok: true; cancelled: boolean } | { ok: false; error: string }>;
    /** Текущие состояния поисков — окно открылось посреди операции. */
    progressList: () => Promise<{ ok: true; events: SearchProgressEvent[] } | { ok: false; error: string }>;
  };
  scan: {
    /** Есть ли сканирование QR на этой платформе (только планшет с камерой). */
    qrSupported: () => Promise<{ ok: true; supported: boolean }>;
    /**
     * Открыть сканер и вернуть текст первого кода. Отмена оператором —
     * ok:false + cancelled (молчим, это не ошибка). Десктоп: всегда ok:false.
     */
    qrScan: () => Promise<{ ok: true; text: string } | { ok: false; error: string; cancelled?: boolean }>;
    /**
     * Что умеет сканер (промт КАРМАНА #178).
     *
     * Окно настроек спрашивает это при открытии и показывает оператору настоящие
     * числа — «максимум сканера: N dpi», какие режимы сканер отдаёт сам, — а не
     * обещание. Сканера нет — приходит отказ с названной причиной.
     */
    capabilities: () => Promise<
      | { ok: true; capabilities: ScanCapabilities; device: { deviceId: string; deviceName: string } }
      | { ok: false; error: string }
    >;
    /**
     * Состояние устройства — что программа знает о сканере ПРЯМО СЕЙЧАС:
     * устройство, его параметры и когда их прочитали (метка времени).
     *
     * Отдельный канал от `capabilities`: первый отвечает «что умеет» и стоит
     * разведки, второй отвечает «что известно сейчас» и стоит ничего — окно
     * перерисовывается по событию `scan:device`, когда параметры изменились.
     */
    device: () => Promise<{ ok: true; device: ScanDeviceState } | { ok: false; error: string }>;
    /**
     * Следить за устройством, пока открыто окно скана.
     *
     * Пока окно открыто, программа перечитывает параметры сканера на лету:
     * оператор включил сканер — через несколько секунд окно показывает его
     * настоящие параметры, и следующий кадр идёт с ними (заказ владельца
     * 07.12.2026: «когда сканер включается — автоматически пересканировать
     * настройки и обновлять их на лету»).
     */
    watch: (args: { active?: boolean }) => Promise<{ ok: true; device?: ScanDeviceState } | { ok: false; error: string }>;
    /**
     * Настройки съёмки оператора — помнятся между съёмками (машинно: сканер
     * привязан к рабочему месту). «Быстрое сканирование» идёт с ними.
     */
    settingsGet: () => Promise<{ ok: true; settings: ScanSettings } | { ok: false; error: string }>;
    settingsSet: (args: { settings?: unknown }) => Promise<{ ok: true; settings: ScanSettings } | { ok: false; error: string }>;
    /**
     * Снять документ со сканера (промт КАРМАНА #148, настройки — #178). Способ
     * захвата — WIA (Windows Image Acquisition), поэтому сканер виден без настроек
     * и без привязки к модели: у МФУ и у отдельного сканера один и тот же путь
     * «драйвер → WIA → кадр».
     *
     * `label` — человеческое имя карточки объекта: по нему и по штампу времени
     * строится имя файла (например «Двигатель 41-26 - скан 26.11.2026 14-32-07.jpg»).
     * `settings` — режим, разрешение и размер, которые выбрал оператор в окне.
     * Формат — JPG, качество 80 %.
     *
     * `actual` — что получилось на самом деле: фактическое разрешение, режим и
     * размер кадра в пикселях. Сканер может не уметь запрошенного (300 dpi или
     * цвет) — тогда оператор должен видеть правду, а не обещание.
     *
     * Кадр возвращается во ВРЕМЕННУЮ папку: сначала оператор называет файл
     * (`scan.place` кладёт его в папку объекта под этим именем), потом он уходит на
     * сервер обычной загрузкой — как файл, взятый с диска.
     *
     * Планшет: канала нет — там нет ни сканера, ни драйвера WIA; отказ приходит
     * с названной причиной.
     */
    document: (args: { label?: string; settings?: ScanSettings }) => Promise<
      { ok: true; path: string; fileName: string; actual: ScanActual | null } | { ok: false; error: string }
    >;
    /**
     * Положить снятый кадр в папку файлов объекта под именем, которое дал оператор.
     *
     * Тем же путём, что и файл с диска: папка объекта на диске → запись о файле на
     * сервере → синхронизация. Право — то же, что у загрузки (`files.upload`).
     */
    place: (args: { path: string; fileName: string; label?: string }) => Promise<
      { ok: true; path: string; fileName: string } | { ok: false; error: string }
    >;
    /** Убрать кадр, который оператор не стал прикладывать. */
    discard: (args: { path: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    /**
     * Устройство или его параметры изменились (сканер включили, он появился или
     * сменился) — показать оператору новое состояние.
     */
    onDevice: (handler: (state: ScanDeviceState) => void) => () => void;
    /**
     * Прогресс съёма: этапы «ищем сканер → снимаем → сохраняем».
     *
     * Честный, без выдуманных процентов: WIA отдаёт кадр целиком, поэтому полоса
     * идёт по этапам, а подпись называет текущий этап словами.
     */
    onProgress: (handler: (event: ScanProgressEvent) => void) => () => void;
  };
  activity: {
    report: (args: { activeDate: string; activeMs: number }) => void;
  };
  log: {
    send: (level: LogLevel, message: string) => Promise<void>;
  };
  logging: {
    getConfig: () => Promise<{ ok: true; enabled: boolean; mode: 'dev' | 'prod' } | { ok: false; error: string }>;
    setEnabled: (enabled: boolean) => Promise<{ ok: true } | { ok: false; error: string }>;
    setMode: (mode: 'dev' | 'prod') => Promise<{ ok: true; mode: 'dev' | 'prod' } | { ok: false; error: string }>;
  };
  settings: {
    uiGet: (args?: {
      userId?: string;
    }) => Promise<
      | {
          ok: true;
          theme: string;
          chatSide: string;
          enterAsTab?: boolean;
          tabsLayout?: {
            order?: string[];
            hidden?: string[];
            trashIndex?: number | null;
            groupOrder?: string[];
            hiddenGroups?: string[];
            collapsedGroups?: string[];
            activeGroup?: string | null;
          } | null;
          shellPrefs?: UiShellPrefs | null;
        }
      | { ok: false; error: string }
    >;
    uiSet: (args: {
      theme?: string;
      decor?: string;
      palette?: string;
      chatSide?: string;
      enterAsTab?: boolean;
      userId?: string;
      tabsLayout?: {
        order?: string[];
        hidden?: string[];
        trashIndex?: number | null;
        groupOrder?: string[];
        hiddenGroups?: string[];
        collapsedGroups?: string[];
        activeGroup?: string | null;
      } | null;
      shellPrefs?: UiShellPrefs | null;
    }) => Promise<
      | {
          ok: true;
          theme: string;
          chatSide: string;
          enterAsTab?: boolean;
          tabsLayout?: {
            order?: string[];
            hidden?: string[];
            trashIndex?: number | null;
            groupOrder?: string[];
            hiddenGroups?: string[];
            collapsedGroups?: string[];
            activeGroup?: string | null;
          } | null;
          shellPrefs?: UiShellPrefs | null;
        }
      | { ok: false; error: string }
    >;
    uiControlGet: () => Promise<
      | {
          ok: true;
          uiDefaultsVersion: number;
          globalDefaults: UiControlSettings;
          userSettings: UiControlSettings | null;
          effective: UiControlSettings;
        }
      | { ok: false; error: string }
    >;
    uiControlSetGlobal: (args: { uiSettings: UiControlSettings; bumpVersion?: boolean }) => Promise<
      | { ok: true; uiDefaultsVersion: number; globalDefaults: UiControlSettings }
      | { ok: false; error: string }
    >;
    uiControlSetUser: (args: { uiSettings: UiControlSettings }) => Promise<
      | {
          ok: true;
          uiDefaultsVersion: number;
          globalDefaults: UiControlSettings;
          userSettings: UiControlSettings;
          effective: UiControlSettings;
        }
      | { ok: false; error: string }
    >;
    releaseWelcomeGet: () => Promise<ReleaseWelcomeGetResult>;
    releaseWelcomeAcknowledge: () => Promise<ReleaseWelcomeAcknowledgeResult>;
  };
  uiScreens: {
    list: () => Promise<{ ok: true; rows: UiScreenListItem[] } | { ok: false; error: string }>;
    get: (id: string) => Promise<{ ok: true; screen: UiScreenDetails } | { ok: false; error: string }>;
    save: (args: {
      id?: string;
      name: string;
      sectionId: string;
      specJson: string;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  };
  shortcuts: {
    get: (args: { userId: string }) => Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
    set: (args: { userId: string; ids: string[] }) => Promise<{ ok: true; ids: string[] } | { ok: false; error: string }>;
  };
  e2eKeys: {
    status: () => Promise<{ ok: true; enabled: boolean; primaryPresent: boolean; previousCount: number; updatedAt: number } | { ok: false; error: string }>;
    export: () => Promise<{ ok: true; ring: { primary: string; previous: string[]; updatedAt: number } } | { ok: false; error: string }>;
    rotate: () => Promise<{ ok: true; ring: { primary: string; previous: string[]; updatedAt: number } } | { ok: false; error: string }>;
  };
  backups: {
    status: () => Promise<{ ok: true; mode: 'live' | 'backup'; backupDate: string | null } | { ok: false; error: string }>;
    nightlyList: () => Promise<
      | { ok: true; backups: Array<{ date: string; name: string; size: number | null; modified: string | null }> }
      | { ok: false; error: string }
    >;
    nightlyEnter: (args: { date: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    nightlyRunNow: () => Promise<{ ok: true; startedAt: number } | { ok: false; error: string }>;
    exit: () => Promise<{ ok: true } | { ok: false; error: string }>;
  };
  auth: {
    status: () => Promise<AuthStatus>;
    // Обновляет permissions по данным сервера (/auth/me) и сохраняет в локальную сессию.
    sync: () => Promise<AuthStatus>;
    login: (args: { username: string; password: string }) => Promise<AuthLoginResult>;
    loginSuggest: (args: { q: string }) => Promise<{ ok: true; rows: Array<{ login: string; fullName: string }> } | { ok: false; error: string }>;
    // Machine-local MRU of recent login names (userData file, survives DB reset).
    loginMru: () => Promise<{ ok: true; logins: string[]; entries?: Array<{ login: string; fullName?: string; lastAt: number }> }>;
    register: (args: { login: string; password: string; fullName: string; position: string }) => Promise<AuthLoginResult>;
    logout: (args: { refreshToken?: string }) => Promise<AuthLogoutResult>;
    changePassword: (args: { currentPassword: string; newPassword: string }) => Promise<{ ok: boolean; error?: string }>;
    /**
     * Токен для публикации релиза (сервер выдаёт его только админу).
     *
     * Раньше веб-админ брал его прямым REST-запросом; теперь — через мост.
     */
    releaseToken: (ttlHours?: number) => Promise<{ ok: boolean; accessToken?: string; expiresAt?: number; error?: string }>;
    profileGet: () => Promise<{ ok: true; profile: AuthProfile } | { ok: false; error: string }>;
    profileUpdate: (args: {
      fullName?: string | null;
      position?: string | null;
      sectionName?: string | null;
      chatDisplayName?: string | null;
      telegramLogin?: string | null;
      maxLogin?: string | null;
    }) => Promise<{ ok: true; profile: AuthProfile } | { ok: false; error: string }>;
    // Workspace-профиль (вкладки/ярлыки/Мой Круг), серверный, подгружается при логине.
    uiProfileGet: () => Promise<{ ok: true; profile: UserUiProfile | null } | { ok: false; error: string }>;
    uiProfileSet: (args: { profile: UserUiProfile }) => Promise<{ ok: true; profile: UserUiProfile; stale: boolean } | { ok: false; error: string }>;
  };
  presence: {
    me: () => Promise<{ ok: true; online: boolean; lastActivityAt: number | null } | { ok: false; error: string }>;
  };
  engines: {
    list: () => Promise<EngineListItem[]>;
    create: () => Promise<{ id: string }>;
    get: (id: string) => Promise<EngineDetails>;
    setAttr: (engineId: string, code: string, value: unknown) => Promise<void>;
    advanceStatus: (args: {
      engineId: string;
      target: 'status_repair_started' | 'status_repaired';
      dateMs: number;
    }) => Promise<{ applied: boolean; reason?: string }>;
    findDuplicateCandidates: (args: { engineNumber: string; excludeEngineId?: string }) => Promise<EngineDuplicateMatches>;
    // Варианты для списка «Установленный характер дефекта»: встроенные + уже введённые.
    reclamationNatures: () => Promise<string[]>;
    findInternalNumberDuplicate: (args: {
      internalNumber: string;
      internalNumberYear: number;
      excludeEngineId?: string;
    }) => Promise<EngineInternalNumberDuplicate | null>;
    /**
     * Точный поиск двигателя по номеру (без «похожих»): документный номер по
     * канон-ключу или внутренний клеймо «41/26». Нужен модулю «Поиск по файлам».
     */
    findExactByNumber: (args: { query: string }) => Promise<
      | {
          ok: true;
          engine: {
            id: string;
            engineNumber: string;
            internalNumberFull: string;
            rmzCode: string;
            matchedBy: 'engine_number' | 'internal_number';
          } | null;
          note: string | null;
        }
      | { ok: false; error: string }
    >;
    /** Известные характеристики двигателя — по дефам «Двигатель» из базы. */
    characteristics: () => Promise<
      | {
          ok: true;
          defs: { code: string; name: string; dataType: string | null; sortOrder: number }[];
        }
      | { ok: false; error: string }
    >;
    reservation: {
      get: (engineId: string) => Promise<EngineReservationResult>;
      acquire: (engineId: string) => Promise<EngineReservationResult>;
      release: (engineId: string) => Promise<EngineReservationResult>;
    };
    /** Удаление карточки: причина обязательна — она уходит в журнал и остаётся в истории номера РМЗ. */
    delete: (engineId: string, reason: string) => Promise<{ ok: boolean; error?: string }>;
    /**
     * Реестр выданных номеров РМЗ с историей создания и удаления — экран «Номера РМЗ».
     * Читается из реплики: строки реестра не удаляются, поэтому тут и живые карточки,
     * и удалённые (со снимком «что было в карточке»).
     */
    rmzNumbers: () => Promise<EngineRmzHistoryItem[]>;
    /** Массовый разбор дублей: полное сканирование НА СЕРВЕРЕ (не по локальному кешу). */
    dedupeAnalyze: (args?: { mode?: EngineDedupeMode }) => Promise<EngineDedupeAnalyzeResult>;
    dedupeMerge: (args: { survivorId: string; loserIds: string[] }) => Promise<EngineDedupeMergeResult>;
    /** Строгая реплика карточки: запись — локально pending, уход в push забирает collectPending. */
    card: {
      get: (id: string) => Promise<{ ok: boolean; row?: Record<string, unknown> | null; error?: string }>;
      save: (args: { id: string; fields: Record<string, unknown> }) => Promise<{
        ok: boolean;
        changed?: boolean;
        error?: string;
      }>;
    };
    /** Пакетный приём списком: превью дублей и заведение карточек одной пачкой. */
    bulkIntake: {
      preview: (args: { text: string }) => Promise<
        { ok: true; preview: EngineBulkIntakePreview } | { ok: false; error: string }
      >;
      apply: (args: EngineBulkIntakeApplyInput) => Promise<EngineBulkIntakeApplyResult>;
    };
  };
  /**
   * Изделия (продукция) — отдельная сущность рядом с двигателем (заказ владельца
   * 09.12.2026): редукторы, каркасы и прочая продукция ведутся по своим этапам.
   *
   * Чтение — ИЗ ЛОКАЛЬНОЙ РЕПЛИКИ `erp_product_cards` (офлайн работает), этапы —
   * из журнала `operations` по коду операции `product_stage`. Принадлежность
   * («На ремфонде» / «По заказу») и текущий этап ВЫВОДЯТСЯ: из договора и из
   * журнала — отдельного флага в карточке нет и быть не должно.
   */
  products: {
    /** Список изделий из локальной реплики. */
    list: () => Promise<{ ok: true; rows: ProductItemListRow[] } | { ok: false; error: string }>;
    /** Карточка изделия с отметками этапов. */
    get: (id: string) => Promise<
      { ok: true; card: ProductItemCard | null } | { ok: false; error: string }
    >;
    /** Отметка этапа: строка в журнал (pending → уходит в push) + пересчёт этапа. */
    markStage: (args: { id: string; code: string; at: number }) => Promise<
      { ok: true; card: ProductItemCard } | { ok: false; error: string }
    >;
  };
  /**
   * Модуль «Поиск по файлам»: источники оператора, поиск по ним и перенос
   * найденного в карточку двигателя. Файлы читает главный процесс.
   */
  fileSearch: {
    pick: () => Promise<
      | { ok: true; sources: FileSearchSource[]; skipped: string[]; supported: string[] }
      | { ok: false; error: string }
    >;
    search: (args: { sources: FileSearchSource[]; query: string }) => Promise<
      { ok: true; result: FileSearchResult } | { ok: false; error: string }
    >;
    /** Абзацы после найденного — по кнопке «показать строки ниже». */
    context: (args: { source: FileSearchSource; paragraphIndex: number; count?: number }) => Promise<
      { ok: true; paragraphs: string[] } | { ok: false; error: string }
    >;
    /**
     * Названия для ссылок карточки: id → номер договора / название заказчика.
     * Без них в карточке видны uuid, а сверка «файл ↔ карточка» бессмысленна.
     */
    resolveLabels: (args: { ids: string[] }) => Promise<
      { ok: true; labels: Record<string, string> } | { ok: false; error: string }
    >;
    sources: {
      get: () => Promise<
        { ok: true; userId: string; sources: FileSearchSource[] } | { ok: false; error: string }
      >;
      set: (args: { sources: FileSearchSource[] }) => Promise<{ ok: true } | { ok: false; error: string }>;
    };
    /**
     * Поиск по папкам: по НАЗВАНИЮ папки или файла (промт КАРМАНА #88).
     * Папки с фотографиями двигателей; найденная папка показывается вместе
     * с крупными превью содержимого.
     */
    pickFolder: () => Promise<
      | { ok: true; folders: FileSearchFolderSource[]; skipped: string[] }
      | { ok: false; error: string }
    >;
    searchFolders: (args: { query: string; scope?: FileSearchFolderSearchScope }) => Promise<
      { ok: true; result: FileSearchFolderResult } | { ok: false; error: string }
    >;
    /**
     * Подсказки номера двигателя по неполному номеру (промт КАРМАНА #155).
     *
     * Оператор набирает в строке поиска последние цифры номера («0889») и ждёт
     * полный номер из базы — как в списке двигателей. Ввод, не похожий на
     * номер, подсказок не даёт.
     */
    engineNumberSuggestions: (args: { q: string; limit?: number }) => Promise<
      { ok: true; suggestions: FileSearchEngineSuggestion[]; total: number } | { ok: false; error: string }
    >;
    /** Крупное превью картинки — по id, который выдал главный процесс. */
    imagePreview: (args: { id: string }) => Promise<
      { ok: true; dataUrl: string } | { ok: false; error: string }
    >;
    /**
     * Отобранные картинки — на печать. `mode: 'os'` — системный мастер печати фотографий.
     *
     * `note` — когда печать ушла не туда, куда просил оператор (например, диалог
     * печати на машине не работает и печать ушла в системный мастер): оператор
     * должен видеть это в сообщении, а не гадать.
     */
    printImages: (args: { ids: string[]; mode?: 'dialog' | 'os' }) => Promise<
      { ok: true; opened?: number; failed?: number; note?: string } | { ok: false; error: string }
    >;
    /** Умеет ли машина системный мастер печати фотографий (кнопка прячется сама). */
    printCapabilities: () => Promise<
      { ok: true; osPrintWizard: boolean } | { ok: false; error: string }
    >;
    /**
     * Действия над отмеченными ЛОКАЛЬНЫМИ файлами (промт КАРМАНА #158).
     *
     * Файлы из выдачи лежат на диске оператора, поэтому у них нет серверного id:
     * главный процесс узнаёт их по выданным id и сам решает, что с ними делать.
     */
    /** PDF одним файлом из отмеченных снимков: диалог сохранения → сборка → открыть. */
    assemblePdf: (args: { ids: string[]; defaultName?: string }) => Promise<
      { ok: true; savePath: string } | { ok: false; error: string }
    >;
    /** Мастер печати фотографий на ВСЕ отмеченные снимки сразу (одно системное окно). */
    printWizard: (args: { ids: string[] }) => Promise<
      { ok: true; folder: string; mode: 'wizard' | 'explorer' } | { ok: false; error: string; folder?: string }
    >;
    /** Открыть папку, где лежат отмеченные файлы (на диске оператора). */
    revealFolder: (args: { ids: string[] }) => Promise<
      { ok: true; folder: string } | { ok: false; error: string }
    >;
    /** Копии отмеченных файлов во временную папку (для почты и отправки). */
    stageForShare: (args: { ids: string[]; label?: string }) => Promise<
      { ok: true; folder: string; paths: string[]; names: string[] } | { ok: false; error: string }
    >;
    /** Убрать временные копии снимков. */
    cleanupTempFolder: (args: { folder: string }) => Promise<
      { ok: true; removed: boolean } | { ok: false; error: string }
    >;
    /** Скопировать пути отмеченных файлов в буфер обмена. */
    copyPaths: (args: { ids: string[] }) => Promise<
      { ok: true; count: number } | { ok: false; error: string }
    >;
    folders: {
      get: () => Promise<
        { ok: true; userId: string; folders: FileSearchFolderSource[] } | { ok: false; error: string }
      >;
      set: (args: { folders: FileSearchFolderSource[] }) => Promise<{ ok: true } | { ok: false; error: string }>;
    };
    /**
     * Карта дерева папки (промт КАРМАНА #180): индекс строится в фоне отдельным
     * процессом, а поиск по этой папке потом отвечает по карте.
     *
     * `status` — состояния индексаций (полоса на экране поиска по папкам);
     * `build` — построить карту по просьбе оператора; `onProgress` — событие
     * из главного процесса (идёт / закончилось / не завершилось).
     */
    folderIndex: {
      status: () => Promise<{ ok: true; jobs: FolderIndexProgress[] } | { ok: false; error: string }>;
      build: (args: { sourceIds?: string[] }) => Promise<{ ok: true; queued: number } | { ok: false; error: string }>;
      onProgress: (handler: (progress: FolderIndexProgress) => void) => () => void;
    };
    /**
     * Автосбор фотографий двигателей из добавленных папок (промт КАРМАНА #279).
     *
     * `report` — отчёт последнего прохода: сколько папок и фотографий собрано,
     * что пропущено и почему, что спросили у нейросети и что она ответила;
     * `run` — собрать сейчас (тот же проход, что идёт по расписанию);
     * `status` — идёт ли сбор сейчас и когда был последний проход.
     */
    photoCollect: {
      report: () => Promise<
        | {
            ok: true;
            report: EnginePhotoCollectReport | null;
            history: EnginePhotoCollectReport[];
          }
        | { ok: false; error: string }
      >;
      status: () => Promise<
        { ok: true; running: boolean; lastStartedAt: number } | { ok: false; error: string }
      >;
      run: () => Promise<{ ok: true; report: EnginePhotoCollectReport } | { ok: false; error: string }>;
    };
    /**
     * Умный перенос данных двигателей из внешних файлов (голосовое владельца
     * 09.12.2026).
     *
     * `report` — отчёт последнего прохода: что прочитано, что записано, что
     * пропущено и почему, и какие вопросы ждут оператора;
     * `run` — перенести сейчас (тот же проход, что идёт по расписанию);
     * `status` — идёт ли перенос сейчас и когда был последний проход;
     * `answer` — ответ оператора на вопрос («записать» / «не записывать»).
     */
    dataImport: {
      report: () => Promise<
        | {
            ok: true;
            report: EngineDataImportReport | null;
            history: EngineDataImportReport[];
            questions: EngineDataImportQuestion[];
          }
        | { ok: false; error: string }
      >;
      status: () => Promise<
        { ok: true; running: boolean; lastStartedAt: number } | { ok: false; error: string }
      >;
      /**
       * Текущий снимок хода переноса: что модуль реально сделал.
       *
       * Отдаёт и то, что уже сделано (в т.ч. в фоновом проходе, который
       * начался до открытия панели) — подписка ниже даёт только будущее.
       */
      progress: () => Promise<
        { ok: true; progress: EngineDataImportProgress | null } | { ok: false; error: string }
      >;
      /** Снимок хода по ходу работы — из главного процесса. */
      onProgress: (handler: (progress: EngineDataImportProgress) => void) => () => void;
      run: () => Promise<{ ok: true; report: EngineDataImportReport } | { ok: false; error: string }>;
      answer: (args: {
        questionId: string;
        decision: 'write' | 'skip';
        fieldCode?: string | undefined;
        /** Вид двигателя — для вопроса о заведении карточки. */
        kind?: 'military' | 'civil' | undefined;
      }) => Promise<{ ok: true; applied: boolean; message: string } | { ok: false; error: string }>;
    };
  };
  /** Передача файлов между Верстаками: отправка коллеге и разбор входящих. */
  desktopTransfer: {
    sendToColleague: (args: { fileId: string; recipientUserId: string }) => Promise<DesktopSendFileResult>;
    inbox: () => Promise<{ ok: true; items: DesktopInboxItem[] } | { ok: false; error: string }>;
  };
  /** Скрипты обслуживания машины парка: архив едет с клиентом, доступен любому вошедшему. */
  clientOps: {
    bundle: () => Promise<ClientOpsBundleInfo>;
    /** Распаковать архив и открыть окно обслуживания; права запрашивает сам скрипт. */
    launch: (args?: { tab?: ClientOpsTab }) => Promise<{ ok: true; dir: string } | { ok: false; error: string }>;
    reveal: () => Promise<{ ok: true } | { ok: false; error: string }>;
    saveCopy: () => Promise<{ ok: true; folder: string } | { ok: false; error: string }>;
    /** Короткая инструкция для системного администратора (из архива скриптов). */
    adminInstruction: () => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    /** «Валентинки»: нативное праздничное оформление рабочего стола. */
    valentinki: {
      /** Состояние оформления: нативный оверлей, настройки, судьба отдельной программы. */
      status: () => Promise<ValentinkiState>;
      /** Поднять нативное оформление (оверлей). */
      launch: () => Promise<ValentinkiLaunchResult>;
      /** Снять нативное оформление. */
      stop: () => Promise<{ ok: true }>;
      /**
       * Решение по отдельной программе «Валентинки»: заменить нативной или оставить.
       *
       * Одно решение на машину (переход на натив, фаза 3 порта): пока его не принято,
       * натив не включается — двух источников оформления быть не должно.
       */
      legacyChoice: (
        choice: Exclude<ValentinkiLegacyChoice, ''>,
      ) => Promise<ValentinkiLegacyChoiceResult>;
      /** Что происходит прямо сейчас: «проверяю…», «снимаю…», «запущено». */
      onProgress: (handler: (progress: ValentinkiProgress) => void) => () => void;
      /** Настройки оформления — из файла самой программы. */
      settings: () => Promise<ValentinkiSettings>;
      /** Переключить настройки оформления прямо из «Матрицы РМЗ». */
      setSettings: (
        patch: Partial<ValentinkiSettings>,
      ) => Promise<{ ok: true; settings: ValentinkiSettings } | { ok: false; error: string }>;
    };
  };
  maintenance: {
    emptyCardsAnalyze: () => Promise<MaintenanceEmptyCardsAnalyzeResult>;
    emptyCardsDelete: (args: { ids: string[] }) => Promise<MaintenanceEmptyCardsDeleteResult>;
  };
  drafts: {
    save: (args: {
      cardType: string;
      cardId: string;
      kind?: 'recovery' | 'explicit';
      title?: string | null;
      payloadJson?: string | null;
      baseUpdatedAt?: number | null;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    list: () => Promise<{ ok: true; drafts: CardDraftRecord[] } | { ok: false; error: string }>;
    get: (args: { cardType: string; cardId: string }) => Promise<
      { ok: true; draft: CardDraftRecord | null } | { ok: false; error: string }
    >;
    clear: (args: { id?: string; cardType?: string; cardId?: string }) => Promise<
      { ok: true; cleared: number } | { ok: false; error: string }
    >;
    /** Событие «черновики изменились» — счётчик на вкладке обновляется сразу. */
    onChanged: (cb: () => void) => () => void;
  };
  operations: {
    list: (engineId: string) => Promise<OperationItem[]>;
    add: (engineId: string, operationType: string, status: string, note?: string, metaJson?: string | null) => Promise<{ id: string }>;
    /**
     * Удаление ручной записи ленты истории. Только ручная запись: этап снимается
     * через `workSheets.stages.remove`, строку работ — на её экране.
     */
    remove: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    /**
     * Правка ручной записи ленты истории: текст действия (`action`), дата (`at`),
     * примечание (`note`) и/или цех (`workshopId` + снимок `workshopName`; `''` — снять).
     * Только ручная запись — этапы, акты, переезды и авто-статусы этим каналом не правятся.
     */
    updateManual: (engineId: string, id: string, patch: { action?: string; at?: number; note?: string; workshopId?: string; workshopName?: string }) => Promise<
      | { ok: true }
      | { ok: false; error: string }
    >;
  };
  audit: {
    list: () => Promise<AuditItem[]>;
    add: (args: AuditAddArgs) => Promise<AuditAddResult>;
  };
  sync: {
    run: () => Promise<SyncRunResult>;
    fullPull: () => Promise<SyncRunResult>;
    status: () => Promise<SyncStatus>;
    /**
     * Постоянное состояние «требуется обновление»: сервер отказал этой сборке в записи
     * или в pull по версии (426). Читается из локальной базы, поэтому переживает
     * перезапуск; `null` — состояния нет.
     */
    upgradeRequired: () => Promise<{
      ok: true;
      required: { requiredVersion: string | null; clientVersion: string | null; surface: 'push' | 'pull'; at: number } | null;
    }>;
    configGet: () => Promise<{ ok: boolean; apiBaseUrl?: string; error?: string }>;
    configSet: (args: { apiBaseUrl: string }) => Promise<{ ok: boolean; error?: string }>;
    reset: () => Promise<{ ok: boolean; error?: string }>;
    resetLocalDb: () => Promise<{ ok: boolean; restarting?: boolean; error?: string }>;
    onProgress: (handler: (event: SyncProgressEvent) => void) => () => void;
    /**
     * Отбросить локальную rejected-строку (09.10.2026): сервер её никогда не примет
     * (permanent), оператор выбрал не чинить, а убрать. Пока только operations —
     * надгробие уезжает штатным push; остальным — отказ с объяснением.
     */
    dropRejectedRow: (args: { table: string; rowId: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    /**
     * Сообщить администратору о застрявшей очереди отправки на сервер (кнопка в
     * баннере). Отчёт уходит на сервер: он кладёт его в чат администратора, в раздел
     * «Критические события» и во внешние каналы (Telegram, МАКС).
     */
    reportStuckPending: () => Promise<
      | { ok: true; alerted: boolean; reason: string | null; text: string; chatSent: boolean }
      | { ok: false; error: string; reportText?: string }
    >;
    /**
     * Текст отчёта по неотправленным данным, лежащим файлом на машине. Отчёт НЕ уходит
     * на сервер: администратору нужен сам файл, а текст оператор копирует и прикладывает
     * к нему.
     */
    pendingExportReport: () => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    /** Показать файл-выгрузку в Проводнике — чтобы оператор приложил его к отчёту. */
    revealPendingExport: (args: { name: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
  };
  changes: {
    list: (args?: { status?: string; limit?: number }) => Promise<ChangesListResult>;
    apply: (args: { id: string }) => Promise<ChangeDecisionResult>;
    reject: (args: { id: string }) => Promise<ChangeDecisionResult>;
  };
  server: {
    health: () => Promise<ServerHealthResult>;
  };
  diagnostics: {
    criticalEventsList: (args?: { days?: number; limit?: number }) => Promise<DiagnosticsCriticalEventsListResult>;
    criticalEventsDelete: (args: { id: string }) => Promise<DiagnosticsCriticalEventDeleteResult>;
    criticalEventsClear: () => Promise<DiagnosticsCriticalEventsClearResult>;
  };
  reports: {
    presetList: () => Promise<ReportPresetListResult>;
    presetPreview: (args: ReportPresetPreviewRequest) => Promise<ReportPresetPreviewResult>;
    presetPdf: (args: ReportPresetPreviewRequest) => Promise<ReportPresetPdfResult>;
    presetCsv: (args: ReportPresetPreviewRequest) => Promise<ReportPresetCsvResult>;
    preset1cXml: (args: ReportPresetPreviewRequest) => Promise<ReportPreset1cXmlResult>;
    presetPrint: (args: ReportPresetPreviewRequest) => Promise<ReportPresetPrintResult>;
    favoritesGet: (args?: { userId?: string }) => Promise<ReportPresetFavoritesResult>;
    favoritesSet: (args: { userId?: string; ids: string[] }) => Promise<ReportPresetFavoritesResult>;
    /** Избранные шаблоны «Моих отчётов» (B8): звезда = избранное + ярлык на Верстак. */
    templateFavoritesGet: (args?: { userId?: string }) => Promise<ReportTemplateFavoritesResult>;
    templateFavoritesSet: (args: { userId?: string; ids: string[] }) => Promise<ReportTemplateFavoritesResult>;
    historyList: (args?: { userId?: string; limit?: number }) => Promise<ReportPresetHistoryListResult>;
    historyAdd: (args: { userId?: string; entry: ReportPresetHistoryEntry }) => Promise<ReportPresetHistoryAddResult>;
    /** Выгрузка личных шаблонов «Моих отчётов» для секции профиля (общие не роумятся). */
    customTemplatesExport: (args: { userId?: string }) => Promise<CustomReportTemplatesResult>;
    /** Вливание личных шаблонов, приехавших с другой машины: локальные строки не трогаются. */
    customTemplatesImport: (args: { userId?: string; templates: unknown[] }) => Promise<CustomReportTemplatesResult>;
    /** Слияние журнала отчётов, приехавшего секцией профиля с другой машины. */
    historyMerge: (args: { userId?: string; entries: unknown[] }) => Promise<ReportPresetHistoryListResult>;
    filterTemplatesList: (args: { userId?: string; presetId: FilterTemplateKey }) => Promise<ReportPresetFilterTemplatesListResult>;
    /** «Популярные настройки» фильтров пресета из локальной телеметрии ui.report_build (этап 7). */
    popularFilters: (args: { presetId: string }) => Promise<
      { ok: true; filters: Record<string, unknown> | null; builds: number } | { ok: false; error: string }
    >;
    /** Roaming шаблонов фильтров через ui_profile (этап 6.3): выгрузка/загрузка всего пользовательского блоба. */
    filterTemplatesExportAll: (args: { userId?: string }) => Promise<
      { ok: true; byPreset: Record<string, ReportPresetFilterTemplate[]> } | { ok: false; error: string }
    >;
    filterTemplatesImportAll: (args: { userId?: string; byPreset: Record<string, unknown> }) => Promise<{ ok: true } | { ok: false; error: string }>;
    filterTemplateSave: (args: {
      userId?: string;
      presetId: FilterTemplateKey;
      template: {
        id?: string;
        name: string;
        filters: ReportPresetFilters;
        disabled: string[];
        enabled?: string[];
        /** Режим списка, который шаблон помнит (промт КАРМАНА #493): `all` | `atPlant`. */
        mode?: string;
        description?: string;
      };
    }) => Promise<ReportPresetFilterTemplateSaveResult>;
    filterTemplateDelete: (args: {
      userId?: string;
      presetId: FilterTemplateKey;
      templateId: string;
    }) => Promise<ReportPresetFilterTemplateSaveResult>;
    // «Мои отчёты»: конструктор поверх пресетов (customReport.ts).
    customSources: () => Promise<CustomReportSourcesResult>;
    customRun: (args: { spec: CustomReportSpecV1 }) => Promise<CustomReportRunIpcResult>;
    customPrint: (args: { spec: CustomReportSpecV1 }) => Promise<{ ok: true } | { ok: false; error: string }>;
    customCsv: (args: { spec: CustomReportSpecV1 }) => Promise<CustomReportCsvResult>;
    customTemplatesList: (args?: { userId?: string }) => Promise<CustomReportTemplatesResult>;
    customTemplateSave: (args: {
      userId?: string;
      template: { id?: string; name: string; spec: CustomReportSpecV1; shared?: boolean };
    }) => Promise<CustomReportTemplatesResult & { id?: string }>;
    customTemplateDelete: (args: { userId?: string; templateId: string }) => Promise<CustomReportTemplatesResult>;
    // CSV: “сколько двигателей на какой стадии” по состоянию на дату endMs.
    periodStagesCsv: (args: { startMs?: number; endMs: number }) => Promise<{ ok: true; csv: string } | { ok: false; error: string }>;
    // CSV: “стадии по группам” (заказчик/контракт/наряд) по link-атрибуту двигателя.
    periodStagesByLinkCsv: (args: { startMs?: number; endMs: number; linkAttrCode: string }) => Promise<
      { ok: true; csv: string } | { ok: false; error: string }
    >;
    defectSupplyPreview: (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) => Promise<
      | {
          ok: true;
          rows: Array<{ contractId: string; contractLabel: string; partName: string; partNumber: string; scrapQty: number; missingQty: number }>;
          totals: { scrapQty: number; missingQty: number };
          totalsByContract: Array<{ contractLabel: string; scrapQty: number; missingQty: number }>;
        }
      | { ok: false; error: string }
    >;
    defectSupplyPdf: (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      contractLabels: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) => Promise<
      | { ok: true; contentBase64: string; fileName: string; mime: string }
      | { ok: false; error: string }
    >;
    defectSupplyPrint: (args: {
      startMs?: number;
      endMs: number;
      contractIds?: string[];
      contractLabels: string[];
      brandIds?: string[];
      includePurchases?: boolean;
    }) => Promise<
      | { ok: true }
      | { ok: false; error: string }
    >;
  };
  /** Избранные разделы оператора: звёздочки на вкладках и в МЕНЮ, большие карточки левой колонки. */
  sections: {
    favoritesGet: (args?: { userId?: string }) => Promise<SectionFavoritesResult>;
    favoritesSet: (args: { userId?: string; ids: string[] }) => Promise<SectionFavoritesResult>;
  };
  /**
   * Карта функций программы: разделы, модули, списки, действия, сущности — как
   * называются в исходниках и как связаны. Правка названия владельцем живёт отдельно
   * от канонических данных.
   */
  featureMap: {
    /** Карта целиком + правки названий владельца. */
    list: () => Promise<FeatureMapListResult>;
    /** Переименовать узел (пустое название — вернуть каноническое). */
    setTitle: (args: { id: string; title: string }) => Promise<FeatureMapTitleResult>;
  };
  scrapCriterion: {
    /** Детали-критерии утиля: помеченные на карточках деталей. */
    /** Наполнить набор критериями по умолчанию (картерные детали) — одноразово. */
    seed: () => Promise<ScrapCriterionSeedResult>;
    /** Текущее состояние метки по детали (для карточки детали). */
    get: (args: { partId: string }) => Promise<ScrapCriterionStateResult>;
    list: () => Promise<ScrapCriterionListResult>;
    /** Сухой прогон: сколько двигателей затронет метка на этих деталях. */
    impact: (args: { partIds: string[] }) => Promise<ScrapCriterionImpactResult>;
    /** Поставить/снять метку «уводит двигатель в утиль» на детали. */
    set: (args: { partId: string; enabled: boolean }) => Promise<ScrapCriterionImpactResult>;
  };
  /**
   * Снятие утиля двигателя (промт КАРМАНА #170): действие «Деталь отремонтирована».
   */
  engineScrap: {
    /** Причины снятия утиля (ремонт / закупка / иное) — их спрашивает программа. */
    reasons: () => Promise<{ ok: true; reasons: string[] }>;
    /**
     * Снять утиль: след в истории ремонта (с причиной и автором) + снятие глобального
     * статуса + возврат детали в ремонтный фонд.
     */
    resolve: (args: {
      engineId: string;
      partId?: string | null;
      partLabel?: string | null;
      outcome?: 'repaired' | 'replaced';
      reason: string;
      atMs?: number | null;
    }) => Promise<{ ok: boolean; error?: string; warning?: string }>;
    /**
     * Проверка согласованности «утиль ↔ этап ремонта»: перечень двигателей, у которых в
     * текущем заезде есть и этап ремонта, и статус утиль.
     */
    consistency: () => Promise<{
      ok: boolean;
      error?: string;
      rows?: Array<{
        engineId: string;
        engineNumber: string | null;
        scrapAt: number | null;
        stageCode: string;
        stageAt: number | null;
      }>;
    }>;
  };
  reportsBuilder: {
    preview: (args: ReportBuilderPreviewRequest) => Promise<ReportBuilderPreviewResult>;
    export: (args: ReportBuilderPreviewRequest & { format: 'html' | 'xlsx' }) => Promise<ReportBuilderExportResult>;
    print: (args: ReportBuilderPreviewRequest & { htmlTitle?: string | null }) => Promise<{ ok: true } | { ok: false; error: string }>;
    exportPdf: (args: ReportBuilderPreviewRequest & { htmlTitle?: string | null }) => Promise<ReportBuilderExportResult>;
    meta: () => Promise<{ ok: true; tables: Array<{ name: string; label: string; columns: ReportBuilderColumnMeta[] }> } | { ok: false; error: string }>;
  };
  admin: {
    /**
     * Клиенты парка (экран «Клиенты» старого веб-админа).
     *
     * Дверь серверная, право `clients.manage`, а оно после 15.12.2026 только у
     * супер-админа (backend-api/src/auth/permissions.ts).
     */
    clients: {
      list: () => Promise<{ ok: boolean; rows?: AdminClientRow[]; error?: string }>;
      update: (args: {
        clientId: string;
        updatesEnabled?: boolean;
        torrentEnabled?: boolean;
        loggingEnabled?: boolean;
        loggingMode?: string;
      }) => Promise<{ ok: boolean; error?: string }>;
      syncRequest: (args: { clientId: string; type: string; payload?: unknown }) => Promise<{ ok: boolean; error?: string }>;
      remove: (args: { clientId: string }) => Promise<{ ok: boolean; error?: string }>;
    };
    /** Диагностика парка (экран «Диагностика» старого веб-админа). */
    diagnostics: {
      consistency: () => Promise<AdminConsoleResult>;
      runConsistency: () => Promise<AdminConsoleResult>;
      pipelineHealth: () => Promise<AdminConsoleResult>;
      clientLastError: (args: { clientId: string }) => Promise<AdminConsoleResult>;
    };
    /** Статистика журнала действий (экран «Статистика» старого веб-админа). */
    statisticsStatus: () => Promise<{ ok: boolean; status?: unknown; error?: string }>;
    entityTypes: {
      list: () => Promise<{ id: string; code: string; name: string; updatedAt: number; deletedAt: number | null }[]>;
      upsert: (args: { id?: string; code: string; name: string }) => Promise<{ ok: boolean; id?: string; error?: string }>;
      deleteInfo: (entityTypeId: string) => Promise<EntityTypeDeleteInfoResult>;
      delete: (args: { entityTypeId: string; deleteEntities: boolean; deleteDefs: boolean }) => Promise<EntityTypeDeleteResult>;
      /** Подтянуть справочник с сервера снимком; при смене id тип ищется по коду (resolvedId). */
      resyncFromServer: (entityTypeId: string) => Promise<MasterdataResyncResult>;
      resyncAllFromServer: () => Promise<MasterdataResyncResult>;
    };
    attributeDefs: {
      listByEntityType: (entityTypeId: string) => Promise<
        {
          id: string;
          entityTypeId: string;
          code: string;
          name: string;
          dataType: string;
          isRequired: boolean;
          sortOrder: number;
          metaJson: string | null;
          updatedAt: number;
          deletedAt: number | null;
        }[]
      >;
      upsert: (args: {
        id?: string;
        entityTypeId: string;
        code: string;
        name: string;
        dataType: string;
        isRequired?: boolean;
        sortOrder?: number;
        metaJson?: string | null;
      }) => Promise<{ ok: boolean; id?: string; error?: string }>;
      deleteInfo: (attributeDefId: string) => Promise<AttributeDefDeleteInfoResult>;
      delete: (args: { attributeDefId: string; deleteValues: boolean }) => Promise<AttributeDefDeleteResult>;
    };
    /** Строгая реплика справочника услуг: `name/description/unit/price/engine_brand_ids`. */
    services: {
      list: () => Promise<DirectoryServiceReplica[]>;
      get: (id: string) => Promise<DirectoryServiceReplica | null>;
      /** Запись карточки через серверную дверь `services.edit`; без сети — честная ошибка. */
      save: (args: DirectoryServiceSaveArgs) => Promise<DirectoryServiceSaveResult>;
    };
    entities: {
      listByEntityType: (entityTypeId: string) => Promise<EntityListItem[]>;
      /** Список типа сразу с атрибутами (ключ — код): один вызов вместо «список + get на строку». */
      listByEntityTypeWithAttrs: (
        entityTypeId: string,
      ) => Promise<Array<{ id: string; updatedAt: number; attributes: Record<string, unknown> }>>;
      create: (entityTypeId: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      // fallbackTypeId (deferred-create): a not-yet-saved card has no row — passing the type
      // synthesizes an empty card on get and materializes the row on the first setAttr.
      get: (id: string, fallbackTypeId?: string) => Promise<EntityDetails>;
      setAttr: (entityId: string, code: string, value: unknown, fallbackTypeId?: string) => Promise<{ ok: boolean; error?: string }>;
      findDuplicates: (args: {
        entityTypeId: string;
        query: { name?: string; article?: string; inn?: string; price?: number };
        excludeEntityId?: string;
      }) => Promise<DuplicateCandidate[]>;
      deleteInfo: (entityId: string) => Promise<EntityDeleteInfoResult>;
      incomingReferences: (
        entityId: string,
      ) => Promise<{ ok: true; groups: IncomingReferenceGroup[] } | { ok: false; error: string }>;
      resolveAndDelete: (
        entityId: string,
        opts: { mode: 'remove' | 'replace' | 'leave'; replacementId?: string },
      ) => Promise<{ ok: true; touched: number } | { ok: false; error: string }>;
      detachLinksAndDelete: (entityId: string) => Promise<EntityDetachLinksAndDeleteResult>;
      softDelete: (entityId: string) => Promise<{ ok: boolean; error?: string }>;
    };
    users: {
      list: () => Promise<
        | {
            ok: true;
            users: {
              id: string;
              username: string;
              login?: string;
              fullName?: string;
              role: string;
              isActive: boolean;
              deleteRequestedAt?: number | null;
              deleteRequestedById?: string | null;
              deleteRequestedByUsername?: string | null;
            }[];
          }
        | { ok: false; error: string }
      >;
      create: (args: {
        login: string;
        password: string;
        role: string;
        fullName?: string;
        accessEnabled?: boolean;
        employeeId?: string;
      }) => Promise<
        | { ok: true; id: string }
        | { ok: false; error: string }
      >;
      update: (
        userId: string,
        args: { role?: string; accessEnabled?: boolean; password?: string; login?: string; fullName?: string },
      ) => Promise<{ ok: boolean; error?: string }>;
      pendingApprove: (args: { pendingUserId: string; action: 'approve' | 'merge'; role?: 'user' | 'admin'; targetUserId?: string }) => Promise<
        | { ok: true }
        | { ok: false; error: string }
      >;
      permissionsGet: (
        userId: string,
      ) => Promise<
        | {
            ok: true;
            user: { id: string; username: string; login?: string; role: string; isActive?: boolean };
            allCodes?: string[];
            base: Record<string, boolean>;
            overrides: Record<string, boolean>;
            effective: Record<string, boolean>;
          }
        | { ok: false; error: string }
      >;
      permissionsSet: (userId: string, set: Record<string, boolean>) => Promise<{ ok: boolean; error?: string }>;
      /** B3/R2: единственный санкционированный путь записи доступов по разделам (был generic setAttr через синк). */
      sectionAccessSet: (
        userId: string,
        membership: Record<string, string>,
      ) => Promise<{ ok: boolean; error?: string; membership?: Record<string, 'viewer' | 'editor'> }>;
      /**
       * B3/R4a: правка ОДНОГО раздела. Предпочтительная форма: базу набора
       * считает сервер, поэтому протухший локальный EAV не может откатить
       * доступы, выданные с другой машины. `sectionAccessSet` остаётся ради
       * сборок в парке, которые об этой двери ещё не знают.
       */
      sectionAccessSetOne: (
        userId: string,
        sectionId: string,
        level: 'viewer' | 'editor' | null,
      ) => Promise<{ ok: boolean; error?: string; membership?: Record<string, 'viewer' | 'editor'> }>;

      delegationsList: (
        userId: string,
      ) => Promise<
        | {
            ok: true;
            delegations: {
              id: string;
              fromUserId: string;
              toUserId: string;
              permCode: string;
              startsAt: number;
              endsAt: number;
              note: string | null;
              createdAt: number;
              createdByUserId: string;
              revokedAt: number | null;
              revokedByUserId: string | null;
              revokeNote: string | null;
            }[];
          }
        | { ok: false; error: string }
      >;
      delegationCreate: (args: {
        fromUserId: string;
        toUserId: string;
        permCode: string;
        startsAt?: number;
        endsAt: number;
        note?: string;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      delegationRevoke: (args: { id: string; note?: string }) => Promise<{ ok: boolean; error?: string }>;
      deleteRequest: (userId: string) => Promise<{ ok: boolean; error?: string }>;
      deleteConfirm: (userId: string) => Promise<{ ok: boolean; error?: string }>;
      deleteCancel: (userId: string) => Promise<{ ok: boolean; error?: string }>;
      /** RBAC #474 M4: очередь заявок на изменение пользователя (админ предлагает — супер-админ решает). */
      changeRequestsList: () => Promise<
        { ok: true; requests: UserChangeRequestItem[] } | { ok: false; error: string }
      >;
      changeRequestsDecide: (args: { id: string; action: 'approve' | 'reject'; note?: string }) => Promise<
        { ok: true; mode: 'applied' | 'rejected' } | { ok: false; error: string }
      >;
      /**
       * Отчёт о доступах: кто каким разделом пользуется.
       *
       * Раньше читался REST-запросом из веб-админа; теперь веб-админ — оболочка
       * над общим рендерером, и отчёт идёт через мост (этап 6 нити веб-паритета).
       */
      accessReport: () => Promise<{ ok: boolean; rows?: Array<Record<string, unknown>>; error?: string }>;
      /** Пересинхронизация сотрудников со справочником (снимок на сервере). */
      resyncEmployees: () => Promise<{ ok: boolean; count?: number; failed?: number; error?: string }>;
    };
    /**
     * Публикация релиза клиента (экран «Админ»).
     *
     * Раньше веб-админ ходил за этими адресами напрямую; теперь — через мост:
     * запрос летит из главного процесса, где сессия и токен.
     */
    releases: {
      publish: (args: {
        version: string;
        notes?: string;
        sha256?: string;
        fileName?: string;
        size?: number;
        metadata?: Record<string, unknown>;
      }) => Promise<{ ok: boolean; error?: string }>;
      latest: () => Promise<{
        ok: boolean;
        release?: { version?: string; created_at?: number; created_by_username?: string } | null;
        error?: string;
      }>;
    };
    /** Метаданные последнего обновления (файл релиза: версия, размер, sha256). */
    updates: {
      latestMeta: () => Promise<{
        ok: boolean;
        version?: string;
        fileName?: string;
        size?: number;
        sha256?: string;
        error?: string;
      }>;
    };
    audit: {
      list: (args?: { limit?: number; fromMs?: number; toMs?: number; actor?: string; actionType?: 'create' | 'update' | 'delete' | 'session' | 'other' }) => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              createdAt: number;
              actor: string;
              action: string;
              actionType: 'create' | 'update' | 'delete' | 'session' | 'other';
              section: string;
              actionText: string;
              documentLabel: string;
              clientId: string | null;
              tableName: string | null;
              entityId: string | null;
              /** Объект строки удалён — ссылку не рисуем (промт КАРМАНА #169). */
              objectDeleted: boolean;
            }>;
          }
        | { ok: false; error: string }
      >;
      /** История одного документа: кто и когда открывал и правил эту карточку. */
      document: (args: { entityId: string; limit?: number }) => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              createdAt: number;
              actor: string;
              action: string;
              actionType: 'create' | 'update' | 'delete' | 'session' | 'other';
              section: string;
              actionText: string;
              documentLabel: string;
              clientId: string | null;
              tableName: string | null;
              entityId: string | null;
              /** Объект строки удалён — ссылку не рисуем (промт КАРМАНА #169). */
              objectDeleted: boolean;
            }>;
          }
        | { ok: false; error: string }
      >;
      dailySummary: (args?: { date?: string; cutoffHour?: number }) => Promise<
        | {
            ok: true;
            rangeStart: number;
            rangeEnd: number;
            cutoffHour: number;
            rows: Array<{
              login: string;
              fullName: string;
              onlineMs: number;
              onlineHours: number;
              created: number;
              updated: number;
              deleted: number;
              totalChanged: number;
            }>;
          }
        | { ok: false; error: string }
      >;
    };
    /** «Удалённое за 3 дня» (промт КАРМАНА #169): список, просмотр, восстановление, окончательное удаление. */
    deleted: {
      list: (args?: { days?: number }) => Promise<
        | {
            ok: true;
            days: number;
            retentionDays: number;
            rows: Array<{
              kind: string;
              id: string;
              name: string;
              section: string;
              deletedAt: number;
              restorePath: string;
              /** Кем удалён (автор удаления из журнала действий). '' — автора в журнале нет. */
              deletedBy: string;
            }>;
          }
        | { ok: false; error: string }
      >;
      /** Что это за объект и что в нём — без восстановления. */
      describe: (args: { kind: string; id: string }) => Promise<
        | { ok: true; fields: Array<{ label: string; value: string }> }
        | { ok: false; error: string }
      >;
      restore: (args: { kind: string; id: string }) => Promise<
        | { ok: true; restorePath: string }
        | { ok: false; error: string }
      >;
      purge: (args: { kind: string; id: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    };
  };
  access: {
    /**
     * Self-read собственного membership «доступа по разделам» — без permission-гейта.
     * `null` = не засеяно либо superadmin (гейтинг не применяется) → меню работает fail-open.
     */
    sectionsSelf: () => Promise<SectionMembership | null>;
    /**
     * Откуда взят membership (см. `SectionMembershipSource`): `replica` — канон, ответ
     * авторитетен; `legacy_eav` — замороженное EAV-зеркало, ответ НЕ авторитетен
     * (разделов, выданных после миграции 0103, в нём нет ни у кого); `none` — не
     * засеяно вовсе.
     *
     * Нужен меню, чтобы оно говорило оператору правду: закрывая раздел, назвать
     * причину — «не выдан вашей учётной записи» или «данные о доступах на этом
     * устройстве не обновлены (нужен синх)». Иначе клиент без налитой реплики
     * отправляет людей искать несуществующую проблему с выдачей прав.
     */
    sectionsSelfSource: () => Promise<SectionMembershipSource>;
  };
  employees: {
    list: () => Promise<EmployeeListItem[]>;
    get: (id: string) => Promise<EntityDetails>;
    create: () => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    setAttr: (
      employeeId: string,
      code: string,
      value: unknown,
      opts?: { force?: boolean },
    ) => Promise<{
      ok: boolean;
      error?: string;
      /** Найденные дубли (при отказе гейта дублей). */
      duplicates?: EmployeeDuplicateHit[];
      /**
       * 'personnel' — табельный номер занят (отказ жёсткий);
       * 'exact' — совпал полный ключ личности (нужно обоснование);
       * 'name' — совпало ФИО (предупреждение).
       */
      blockReason?: 'personnel' | 'exact' | 'name';
    }>;
    /**
     * Единая дверь записи карточки: поля приходят ЦЕЛИКОМ, гейт дублей считает
     * полный ключ личности (ФИО + табельный номер + должность + дата приёма + ДР).
     * При отказе вернёт `blockReason` и список найденных карточек.
     */
    cardSave: (
      employeeId: string,
      fields: Record<string, unknown>,
      opts?: { force?: boolean },
    ) => Promise<{
      ok: boolean;
      error?: string;
      /**
       * 'name' — совпало ФИО (однофамильцы, можно подтвердить);
       * 'exact' — совпал полный ключ личности (нужно обоснование);
       * 'personnel' — совпал табельный номер (обхода нет).
       */
      blockReason?: 'name' | 'exact' | 'personnel';
      /** Найденные карточки: оператору показываем, к кому идти. */
      duplicates?: EmployeeDuplicateHit[];
    }>;
    /**
     * Обоснование обхода гейта дублей: оператор подтвердил, что это другой человек.
     * Ложится в журнал критических событий на сервере.
     */
    dedupeOverride: (args: { employeeId: string; reason: string }) => Promise<{ ok: boolean; error?: string }>;
    delete: (employeeId: string) => Promise<{ ok: boolean; error?: string }>;
    merge: () => Promise<{ ok: true; stats?: any } | { ok: false; error: string }>;
    /** Подтянуть карточки сотрудников снимком с сервера и прогнать синхронизацию следом. */
    resyncFromServer: () => Promise<MasterdataResyncResult>;
    /** Дубли сотрудников: что нашлось (ничего не меняет). */
    dedupeAnalyze: () => Promise<EmployeeDedupeAnalyzeResult>;
    /**
     * Точечная проверка при создании/правке карточки: есть ли уже такой сотрудник
     * (по ФИО или по табельному номеру).
     */
    dedupeCheck: (args: { fullName?: string; personnelNumber?: string; excludeId?: string }) => Promise<EmployeeDedupeCheckResult>;
    /**
     * Слияние записей одного человека. `loserIds` — сколько угодно дублей за раз,
     * основной оператор выбирает сам; `dryRun` возвращает тот же отчёт, ничего не
     * записывая, — им проверяют слияние до боевого.
     */
    dedupeMerge: (args: { survivorId: string; loserIds: string[]; dryRun?: boolean }) => Promise<EmployeeDedupeGroupMergeResult>;
    departmentsList: () => Promise<EntityListItem[]>;
    /** Справочник должностей для карточки сотрудника (гейт `employees.view`). */
    positionsList: () => Promise<EntityListItem[]>;
    /**
     * Завести должность из карточки сотрудника (гейт `employees.create`, не
     * `masterdata.edit`): карточку ведёт кадровик, которому остальной справочник
     * не нужен. Существующая должность возвращается как `reused` — дублей нет.
     */
    positionsCreate: (label: string) => Promise<{ ok: true; id: string; reused: boolean } | { ok: false; error: string }>;
    defs: () => Promise<EmployeeAttributeDef[]>;
    permissionsGet: (userId: string) => Promise<
      | {
          ok: true;
          user: { id: string; username: string; login?: string; role: string; isActive?: boolean };
          allCodes: string[];
          base: Record<string, boolean>;
          overrides: Record<string, boolean>;
          effective: Record<string, boolean>;
        }
      | { ok: false; error: string }
    >;
    /** Membership одного сотрудника из локальной реплики (R4b); null = реплика не налита. */
    sectionMembershipGet: (userId: string) => Promise<
      | { ok: true; membership: Record<string, 'viewer' | 'editor'> | null }
      | { ok: false; error: string }
    >;
  };
  timesheets: {
    codes: () => Promise<{ ok: true; codes: TimesheetCodeDef[] } | { ok: false; error: string }>;
    departments: () => Promise<{ ok: true; rows: Array<{ id: string; name: string }> } | { ok: false; error: string }>;
    list: (args?: { workshopId?: string; departmentId?: string; year?: number }) => Promise<{ ok: true; rows: TimesheetHeader[] } | { ok: false; error: string }>;
    get: (id: string) => Promise<{ ok: true; timesheet: TimesheetData } | { ok: false; error: string }>;
    create: (args: { workshopId?: string; departmentId?: string; year: number; month: number; weekMode?: 5 | 6; shiftHours?: number }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    update: (args: { id: string; status?: 'draft' | 'closed'; weekMode?: 5 | 6; normHours?: number | null }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    addRows: (args: { timesheetId: string; employees: Array<{ employeeId: string; tabNumber?: string | null; position?: string | null }> }) => Promise<{ ok: true; added: number } | { ok: false; error: string }>;
    reorderRows: (args: { timesheetId: string; rowIds: string[] }) => Promise<{ ok: true; updated: number } | { ok: false; error: string }>;
    removeRow: (rowId: string) => Promise<{ ok: true; rowId: string } | { ok: false; error: string }>;
    setCells: (args: { rowId: string; cells: Array<{ day: number; code?: string | null; hours?: number | null; comment?: string | null }> }) => Promise<{ ok: true; written: number } | { ok: false; error: string }>;
  };
  update: {
    check: () => Promise<UpdateCheckResult>;
    status: () => Promise<{ ok: true; status: UpdateRuntimeState } | { ok: false; error: string }>;
    reset: () => Promise<{ ok: true } | { ok: false; error: string }>;
    downloadDirGet: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
    downloadDirPick: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
    /** Установить скачанное обновление сейчас (кнопка оператора; фон больше не ставит молча). */
    installNow: () => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Состояние обновления в главном окне: полоса прогресса и вопрос «сейчас или позже». */
    onState: (handler: (state: UpdateRuntimeState) => void) => () => void;
  };
  checklists: {
    templatesList: (args?: { stage?: string }) => Promise<
      | { ok: true; templates: RepairChecklistTemplate[] }
      | { ok: false; error: string }
    >;
    engineGet: (args: { engineId: string; stage: string }) => Promise<
      | { ok: true; operationId: string | null; payload: RepairChecklistPayload | null; templates: RepairChecklistTemplate[] }
      | { ok: false; error: string }
    >;
    engineSave: (args: {
      engineId: string;
      stage: string;
      templateId: string;
      operationId?: string | null;
      answers: RepairChecklistAnswers;
      attachments?: FileRef[];
      /** Автозаполнение, а не правка оператора: пока двигатель не сохранён, лист не пишется (`deferred`). */
      auto?: boolean;
    }) => Promise<
      | { ok: true; operationId: string }
      | { ok: true; operationId: null; deferred: true }
      | { ok: false; error: string }
    >;
    /** Ф2: зафиксировать версию акта (комплектности/дефектовки) при печати. Дедуп идентичных подряд. */
    engineActSnapshot: (args: {
      engineId: string;
      actType: EngineActType;
      rows: EngineInventoryRow[];
      header: { engineBrand: string; engineNumber: string; contractNumber: string; engineInternalNumber?: string };
      answers: RepairChecklistAnswers;
      selectedCount: number;
    }) => Promise<
      | { ok: true; operationId: string; version: number; deduped: boolean }
      | { ok: false; error: string }
    >;
    /** Ф2: история версий акта по двигателю (новые сверху). */
    engineActVersions: (args: { engineId: string; actType: EngineActType }) => Promise<
      | { ok: true; versions: EngineActVersionRecord[] }
      | { ok: false; error: string }
    >;
    /** Двусторонняя связь акта и этапа (09.10.2026): дату, сменённую в истории, донести до листа. */
    engineSetAnswerDate: (args: { engineId: string; stage: string; code: string; atMs: number }) => Promise<
      | { ok: true }
      | { ok: false; error: string }
    >;
    /** Ф5 (GAP-6): история статусов деталей двигателя (события part_status_event, новые сверху). */
    enginePartStatusEvents: (args: { engineId: string }) => Promise<
      | { ok: true; events: Array<PartStatusEventPayload & { operationId: string; at: number; by: string }> }
      | { ok: false; error: string }
    >;
    /** Ремфонд Ф3: номерные экземпляры деталей двигателя (личные набитые номера). */
    engineStampedInstances: (args: { engineId: string }) => Promise<
      | { ok: true; instances: Array<RepairFundInstancePayload & { operationId: string; at: number }> }
      | { ok: false; error: string }
    >;
    /** Ремфонд Ф4: версии печатного «требования к заказчику» (новые сверху). */
    requirementVersions: (args: { engineId: string }) => Promise<
      | { ok: true; versions: RepairFundRequirementVersionRecord[] }
      | { ok: false; error: string }
    >;
    /** Ремфонд Ф4: сохранить снимок требования (печать = новая версия, дедуп идентичных). */
    requirementSnapshot: (args: {
      engineId: string;
      instances: RepairFundInstancePayload[];
      header: { engineBrand: string; engineNumber: string; contractNumber: string; engineInternalNumber?: string };
    }) => Promise<{ ok: true; operationId: string; version: number; deduped: boolean } | { ok: false; error: string }>;
  };

  supplyRequests: {
    list: (args?: { q?: string; month?: string }) => Promise<
      | {
          ok: true;
          requests: {
            id: string;
            requestNumber: string;
            compiledAt: number;
            status: SupplyRequestStatus;
                sentAt?: number | null;
                arrivedAt?: number | null;
            title: string;
                itemsCount: number;
            departmentId: string;
            workshopId: string | null;
            sectionId: string | null;
            updatedAt: number;
            attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
          }[];
        }
      | { ok: false; error: string }
    >;
    get: (id: string) => Promise<{ ok: true; payload: SupplyRequestPayload } | { ok: false; error: string }>;
    create: () => Promise<{ ok: true; id: string; payload: SupplyRequestPayload } | { ok: false; error: string }>;
    update: (args: { id: string; payload: SupplyRequestPayload }) => Promise<{ ok: true; requestNumber: string } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    transition: (args: { id: string; action: string; note?: string | null }) => Promise<
      | { ok: true; payload: SupplyRequestPayload }
      | { ok: false; error: string }
    >;
  };
  workOrders: {
    list: (args?: { q?: string; month?: string }) => Promise<
      | {
          ok: true;
          rows: Array<{
            id: string;
            workOrderNumber: number;
            orderDate: number;
            startDate: number | null;
            workType: string;
            crewCount: number;
            performerSurnames: string;
            totalAmountRub: number;
            updatedAt: number;
            status: string;
            linkedDocumentId: string | null;
            dueDate: number | null;
            completedAt: number | null;
            engineBrand: string;
            engineNumber: string;
            acceptedByEmployeeId: string | null;
          }>;
        }
      | { ok: false; error: string }
    >;
    get: (id: string) => Promise<
      | { ok: true; payload: WorkOrderPayload; status: string; updatedAt: number }
      | { ok: false; error: string }
    >;
    /** Наряды, где задействована деталь — для панели «Где используется» карточки детали. */
    usageByPart: (partId: string) => Promise<
      | { ok: true; rows: Array<{ id: string; workOrderNumber: number }> }
      | { ok: false; error: string }
    >;
    activeAssemblyVariant: (engineId: string) => Promise<
      | { ok: true; variantGroup: string | null }
      | { ok: false; error: string }
    >;
    /** Гейт дублей: сборочные наряды двигателя, кроме `excludeId` (самого редактируемого). */
    assemblyForEngine: (args: { engineId: string; excludeId?: string }) => Promise<
      | { ok: true; rows: import('../domain/workOrder.js').AssemblyEngineWorkOrderRef[] }
      | { ok: false; error: string }
    >;
    create: () => Promise<{ ok: true; id: string; payload: WorkOrderPayload } | { ok: false; error: string }>;
    update: (args: { id: string; payload: WorkOrderPayload }) => Promise<{ ok: true; workOrderNumber: number } | { ok: false; error: string }>;
    /** Смена номера наряда — только суперадмин (обычный `update` номер не пускает). */
    setNumber: (args: { id: string; workOrderNumber: number }) => Promise<
      { ok: true; workOrderNumber: number } | { ok: false; error: string }
    >;
    delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    close: (args: { operationId: string; expectedUpdatedAt?: number }) => Promise<
      | { ok: true; operationId: string; documentId: string | null; posted: boolean; updatedAt: number }
      | { ok: false; error: string }
    >;
    saveAssemblyDraft: (args: { operationId: string; expectedUpdatedAt?: number }) => Promise<
      | { ok: true; operationId: string; documentId: string; reserved: boolean; updatedAt: number }
      | { ok: false; error: string }
    >;
    issueAssembly: (args: { operationId: string }) => Promise<
      | { ok: true; operationId: string; state: 'issued' | 'issued_with_shortage'; documentId: string | null; payload: WorkOrderPayload }
      | { ok: false; code?: string; error: string; shortages?: import('../domain/workOrder.js').AssemblyShortageItem[]; materialHash?: string }
    >;
    setIssuedState: (args: { operationId: string; issued: boolean; reason?: string }) => Promise<
      | { ok: true; operationId: string; payload: WorkOrderPayload }
      | { ok: false; code?: string; error: string; shortages?: import('../domain/workOrder.js').AssemblyShortageItem[]; materialHash?: string }
    >;
    requestAssemblyShortageApproval: (args: { operationId: string; reason: string }) => Promise<
      | { ok: true; id: string; materialHash: string; shortages: import('../domain/workOrder.js').AssemblyShortageItem[] }
      | { ok: false; error: string }
    >;
    getAssemblyShortageApproval: (args: { operationId: string }) => Promise<
      | {
          ok: true;
          approval: null | {
            id: string;
            operationId: string;
            materialHash: string;
            status: 'requested' | 'approved' | 'rejected' | 'invalidated';
            reason: string;
            requestedBy: string;
            requestedAt: number;
            shortages: import('../domain/workOrder.js').AssemblyShortageItem[];
            decidedBy?: string;
            decidedAt?: number;
            decisionReason?: string;
          };
        }
      | { ok: false; error: string }
    >;
    decideAssemblyShortageApproval: (args: { approvalId: string; approve: boolean; reason: string }) => Promise<
      | { ok: true; id: string; status: 'approved' | 'rejected' }
      | { ok: false; error: string }
    >;
    postAssembly: (args: { operationId: string; expectedUpdatedAt?: number }) => Promise<
      | { ok: true; operationId: string; documentId: string; posted: boolean; updatedAt: number }
      | { ok: false; error: string }
    >;
    deleteAssemblyDraft: (args: { operationId: string; expectedUpdatedAt?: number }) => Promise<
      | { ok: true; operationId: string; updatedAt: number }
      | { ok: false; error: string }
    >;
    createAssemblyFromForecast: (args: {
      variantKey: string;
      brandId: string;
      engineBrandName?: string;
      /** Phase 2.4 PR 1: каждая required-part строка может опционально нести предлагаемый склад
       * (warehouse_locations.id, uuid). Если задан — попадает в line.sourceWarehouseId нового наряда. */
      requiredParts: Array<{ partId: string; qty: number; partLabel: string; sourceWarehouseId?: string }>;
      /** v1.29.2 followup: если прогноз построен с `assemblyForecastOnSiteOnly`, строка варианта
       * уже привязана к конкретному двигателю в ремонте — он пробрасывается в наряд. */
      engineId?: string;
      engineNumber?: string;
    }) => Promise<
      | { ok: true; id: string; workOrderNumber: number }
      | { ok: false; error: string }
    >;
    assemblyReturn: (args: {
      engineId: string;
      reason?: string | null;
      /** Операционная дата документа (учёт «задним числом»); по умолчанию — сейчас. */
      docDate?: number;
      lines: Array<{ nomenclatureId: string; qty: number; mode: 'rework' | 'scrap'; instanceIds?: string[] }>;
    }) => Promise<
      { ok: true; documentId: string; posted: boolean; docNo?: string; docDate?: number } | { ok: false; error: string }
    >;
    /** Что сейчас «в сборке» по двигателю (для диалога возврата: prefill + проверка «не больше, чем списано»). */
    assemblyInProgress: (
      engineId: string,
    ) => Promise<
      | { ok: true; rows: Array<{ nomenclatureId: string; name: string | null; code: string | null; qty: number }> }
      | { ok: false; error: string }
    >;
    /** Ф5 (GAP-4 вход): черновик Repair-наряда из строк дефектовки «свой ремонт». */
    createRepairFromDefects: (args: {
      engineId: string;
      engineNumber?: string;
      engineBrandId?: string;
      engineBrandName?: string;
      items: Array<{
        partId: string;
        qty: number;
        partLabel: string;
        /** Клейма экземпляров из строк дефектовки — снимок в строку наряда («№ детали» на печати). */
        stampedNumbers?: string[];
        defectOrigin?: import('../domain/supplyRequest.js').DefectOrigin;
      }>;
    }) => Promise<
      | { ok: true; id: string; workOrderNumber: number }
      | { ok: false; error: string }
    >;
    /** Ф5 (GAP-4): производные статусы «в ремонте/готова к сборке» по деталям двигателя (key = partId). */
    engineRepairPartStates: (engineId: string) => Promise<
      | { ok: true; states: Record<string, EngineRepairPartState> }
      | { ok: false; error: string }
    >;
  };

  workOrderTemplates: {
    list: (args?: { kind?: WorkOrderKind }) => Promise<
      | { ok: true; templates: WorkOrderTemplateSummary[] }
      | { ok: false; error: string }
    >;
    get: (id: string) => Promise<
      | { ok: true; template: WorkOrderTemplateDto }
      | { ok: false; error: string }
    >;
    create: (args: {
      workOrderKind: WorkOrderKind;
      name: string;
      payloadOverrides?: Record<string, unknown>;
      hiddenFields?: string[];
      lines?: WorkOrderTemplateLine[];
    }) => Promise<
      | { ok: true; template: WorkOrderTemplateDto }
      | { ok: false; error: string }
    >;
    update: (args: {
      id: string;
      name?: string;
      payloadOverrides?: Record<string, unknown>;
      hiddenFields?: string[];
      lines?: WorkOrderTemplateLine[];
    }) => Promise<
      | { ok: true; template: WorkOrderTemplateDto }
      | { ok: false; error: string }
    >;
    delete: (id: string) => Promise<
      | { ok: true; deleted: true }
      | { ok: false; error: string }
    >;
  };

  engineActTemplates: {
    list: (args?: { engineBrandId?: string }) => Promise<
      | { ok: true; templates: EngineActTemplateSummary[] }
      | { ok: false; error: string }
    >;
    get: (id: string) => Promise<
      | { ok: true; template: EngineActTemplateDto }
      | { ok: false; error: string }
    >;
    create: (args: { engineBrandId: string; name: string; payload?: EngineActTemplatePayload }) => Promise<
      | { ok: true; template: EngineActTemplateDto }
      | { ok: false; error: string }
    >;
    update: (args: { id: string; name?: string; payload?: EngineActTemplatePayload }) => Promise<
      | { ok: true; template: EngineActTemplateDto }
      | { ok: false; error: string }
    >;
    delete: (id: string) => Promise<
      | { ok: true; deleted: true }
      | { ok: false; error: string }
    >;
  };

  signatureCaptions: {
    list: () => Promise<{ ok: true; captions: string[] } | { ok: false; error: string }>;
    add: (args: { text: string }) => Promise<
      | { ok: true; added: boolean }
      | { ok: false; error: string }
    >;
  };

  workshops: {
    list: (args?: { activeOnly?: boolean }) => Promise<
      | {
          ok: true;
          rows: Array<{
            id: string;
            code: string;
            name: string;
            isActive: boolean;
            displayOrder: number;
            deprecatedAt: number | null;
            metadataJson: string | null;
            createdAt: number;
            updatedAt: number;
          }>;
        }
      | { ok: false; error: string }
    >;
    stats: (args?: { from?: string; to?: string; workshopId?: string }) => Promise<
      { ok: true; result: WorkshopStatsResult } | { ok: false; error: string }
    >;
    upsert: (args: {
      id?: string;
      code: string;
      name: string;
      isActive?: boolean;
      displayOrder?: number;
      metadataJson?: string | null;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    getRepairTemplate: (workshopId: string) => Promise<
      | {
          ok: true;
          template: {
            workshopId: string;
            lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
            updatedAt: number | null;
            updatedBy: string | null;
          };
        }
      | { ok: false; error: string }
    >;
    setRepairTemplate: (args: {
      workshopId: string;
      lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => Promise<{ ok: true; workshopId: string; lineCount: number } | { ok: false; error: string }>;
    listRepairTemplates: (workshopId: string) => Promise<
      | {
          ok: true;
          templates: Array<{
            id: string;
            workshopId: string;
            name: string;
            lineCount: number;
            updatedAt: number | null;
          }>;
        }
      | { ok: false; error: string }
    >;
    getRepairTemplateById: (args: { workshopId: string; templateId: string }) => Promise<
      | {
          ok: true;
          template: {
            id: string;
            workshopId: string;
            name: string;
            lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
            updatedAt: number | null;
            updatedBy: string | null;
          };
        }
      | { ok: false; error: string }
    >;
    createRepairTemplate: (args: {
      workshopId: string;
      name: string;
      lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => Promise<
      | {
          ok: true;
          template: {
            id: string;
            workshopId: string;
            name: string;
            lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
            updatedAt: number | null;
            updatedBy: string | null;
          };
        }
      | { ok: false; error: string }
    >;
    updateRepairTemplate: (args: {
      workshopId: string;
      templateId: string;
      name?: string;
      lines?: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
    }) => Promise<
      | {
          ok: true;
          template: {
            id: string;
            workshopId: string;
            name: string;
            lines: Array<{ nomenclatureId: string; unit: string; defaultQty?: number; serviceId?: string }>;
            updatedAt: number | null;
            updatedBy: string | null;
          };
        }
      | { ok: false; error: string }
    >;
    deleteRepairTemplate: (args: { workshopId: string; templateId: string }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
  };

  warehouseLocations: {
    list: (args?: { type?: 'system' | 'workshop' | 'regular'; activeOnly?: boolean }) => Promise<
      | {
          ok: true;
          rows: Array<{
            id: string;
            type: 'system' | 'workshop' | 'regular';
            code: string;
            name: string;
            workshopId: string | null;
            isActive: boolean;
            sortOrder: number;
            metadataJson: string | null;
            createdAt: number;
            updatedAt: number;
          }>;
        }
      | { ok: false; error: string }
    >;
    registerUsage: () => Promise<
      | { ok: true; usage: Record<string, number> }
      | { ok: false; error: string }
    >;
    upsert: (args: {
      id?: string;
      type: 'workshop' | 'regular';
      code: string;
      name: string;
      workshopId?: string | null;
      isActive?: boolean;
      sortOrder?: number;
      metadataJson?: string | null;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  };

  servicePricing: {
    orders: {
      list: (args?: { status?: string }) => Promise<
        { ok: true; rows: Array<ServicePriceOrderDto & { linesCount: number }> } | { ok: false; error: string }
      >;
      upsert: (args: {
        id?: string;
        orderNumber: string;
        orderDate: number;
        title: string;
        notes?: string | null;
        documentLink?: string | null;
        issuedByEmployeeId?: string | null;
        effectiveFrom: number;
        status?: string;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    history: {
      list: (args?: { orderId?: string; serviceId?: string; nomenclatureId?: string }) => Promise<
        | {
            ok: true;
            rows: Array<
              ServicePriceHistoryDto & {
                serviceName: string | null;
                nomenclatureName: string | null;
                nomenclatureCode: string | null;
              }
            >;
          }
        | { ok: false; error: string }
      >;
      set: (args: { serviceId: string; orderId: string; price: number; effectiveFrom?: number; notes?: string | null }) => Promise<
        { ok: true; id: string; applied: boolean; appliedPrice: number | null; applyReason?: string } | { ok: false; error: string }
      >;
      delete: (id: string) => Promise<{ ok: true; id: string; applied: boolean; appliedPrice: number | null } | { ok: false; error: string }>;
    };
    current: (serviceId: string) => Promise<{ ok: true; row: ServicePriceHistoryDto | null } | { ok: false; error: string }>;
  };
  /** Кладовщик (СИЗ): нормы, карточки, группы, отпуска, коллективные — только на сервере (REST `/ppe/*`). */
  ppe: {
    norms: {
      /** Вид набора в фильтре: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26). */
      list: (args?: {
        postTitle?: string;
        gender?: 'M' | 'F';
        season?: 'winter' | 'summer';
        kind?: 'workwear' | 'soap';
      }) => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              name: string;
              postTitle: string | null;
              departmentId: string | null;
              gender: 'M' | 'F' | null;
              season: 'winter' | 'summer' | null;
              isDuty: boolean;
              validFrom: number;
              validTo: number | null;
              linesCount: number;
              /** Основание набора: профессия приказа и его пункт. */
              occupationId: string | null;
              sourceKind: string | null;
              sourceLabel: string | null;
              occupationCode: string | null;
              occupationPost: string | null;
              /** Вид набора: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131). */
              kind: 'workwear' | 'soap';
            }>;
          }
        | { ok: false; error: string }
      >;
      get: (id: string) => Promise<
        | {
            ok: true;
            normSet: {
              id: string;
              name: string;
              postTitle: string | null;
              departmentId: string | null;
              gender: 'M' | 'F' | null;
              season: 'winter' | 'summer' | null;
              isDuty: boolean;
              validFrom: number;
              validTo: number | null;
              /** Основание набора: профессия приказа и его пункт. */
              occupationId: string | null;
              sourceKind: string | null;
              sourceLabel: string | null;
              occupationCode: string | null;
              occupationPost: string | null;
              /** Вид набора: 'workwear' — спецодежда, 'soap' — мыло (миграция 0131). */
              kind: 'workwear' | 'soap';
              lines: Array<{
                id: string;
                nomenclatureId: string;
                /** Наименование и код позиции с сервера: реплика номенклатуры на клиенте может отставать. */
                nomenclatureName: string | null;
                nomenclatureCode: string | null;
                /** Сертификат позиции (миграция 0127): вид СИЗ. Пересекается между наборами, внутри набора — разный. */
                certificate: string | null;
                /** Торговое наименование позиции набора («Костюм МОТОР»). */
                tradeName: string | null;
                qty: number;
                /** Срок носки; `null` — срока нет (годовая норма без срока, «до износа»). */
                wearMonths: number | null;
                /** Вид нормы: 'months' | 'until_wearout' | 'by_manufacturer' | 'annual' | 'months_clerk'. */
                wearKind: PpeWearKind | null;
                unit: string | null;
                /** Пункт приказа, из которого взята позиция. */
                sourceLabel: string | null;
                sourceKind: string | null;
                specId: string | null;
              }>;
            };
          }
        | { ok: false; error: string }
      >;
      /**
       * Срок носки по позиции проставляет кладовщик (решение владельца от 05.11): у годовой
       * нормы («1 шт.», «12 пар») срока в приказе нет, а выводить его из количества нельзя —
       * это разные величины. Срок действует на всех сотрудников профессии.
       */
      setWearPeriod: (args: { id: string; wearMonths: number | null }) => Promise<
        { ok: true; id: string; wearKind: string; wearMonths: number | null } | { ok: false; error: string }
      >;
      upsert: (args: {
        id?: string;
        name: string;
        postTitle?: string | null;
        departmentId?: string | null;
        gender?: 'M' | 'F' | null;
        season?: 'winter' | 'summer' | null;
        isDuty?: boolean;
        /** Вид набора: 'workwear' — спецодежда, 'soap' — мыло (промты КАРМАНА #21/#26). */
        kind?: 'workwear' | 'soap' | null;
        validFrom?: number;
        validTo?: number | null;
        lines: Array<{ nomenclatureId: string; qty: number; wearMonths: number | null; wearKind?: string | null }>;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    cards: {
      /** Вид карточки: 'workwear' — спецодежда, 'soap' — мыло. */
      open: (args: { employeeId: string; kind?: 'workwear' | 'soap' }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      /**
       * Список карточек СИЗ: строка на сотрудника. Считает сервер — тем же ядром
       * `shared/ppe`, что и карточка, иначе список и карточка говорят разное про «пора».
       */
      overview: () => Promise<
        | {
            ok: true;
            rows: Array<{
              employeeId: string;
              fullName: string;
              personnelNo: string | null;
              /** Должность сотрудника — по ней подбираются нормы приказа (п. 11 приказа). */
              postTitle: string | null;
              isActive: boolean;
              sizes: { clothes: string; shoes: string; height: string };
              cardId: string | null;
              cardState: 'none' | 'open' | 'closed';
              cardOpenedAt: number | null;
              normSetCount: number;
              normPositionCount: number;
              issueCount: number;
              lastIssuedAt: number | null;
              nextDueAt: number | null;
              status: 'overdue' | 'dueSoon' | 'ok' | 'neverIssued' | 'returned' | 'noNorms';
              overdueCount: number;
              dueSoonCount: number;
              fillPercent: number;
            }>;
          }
        | { ok: false; error: string }
      >;
      get: (id: string) => Promise<
        | {
            ok: true;
            card: {
              id: string;
              employeeId: string;
              openedAt: number;
              closedAt: number | null;
              norms: Array<{ normSetId: string; name: string; assignedAt: number }>;
              entries: Array<{
                id: string;
                nomenclatureId: string;
                qty: number;
                issuedAt: number;
                documentId: string;
                /** Возврат СИЗ (миграция 0126): дата «получил обратно» — `null`, пока не сдали. */
                returnedAt: number | null;
                /** Кто принял (логин). */
                returnedBy: string | null;
                /** Процент износа, вносит кладовщик. */
                wearPercent: number | null;
              }>;
            };
          }
        | { ok: false; error: string }
      >;
      byEmployee: (employeeId: string, kind?: 'workwear' | 'soap') => Promise<
        | {
            ok: true;
            card: {
              id: string;
              employeeId: string;
              /** Вид карточки: 'workwear' — спецодежда, 'soap' — мыло. */
              kind: 'workwear' | 'soap';
              openedAt: number;
              closedAt: number | null;
              norms: Array<{ normSetId: string; name: string; assignedAt: number }>;
              entries: Array<{
                id: string;
                nomenclatureId: string;
                qty: number;
                issuedAt: number;
                documentId: string;
                returnedAt: number | null;
                returnedBy: string | null;
                wearPercent: number | null;
              }>;
            };
          }
        | { ok: false; error: string }
      >;
      assignNorms: (args: { cardId: string; normSetIds: string[] }) => Promise<{ ok: true; assigned: number } | { ok: false; error: string }>;
      /**
       * Набор норм заводится прямо из карточки СИЗ — одним действием (промт КАРМАНА #21):
       * набор создаётся и сразу назначается карточке, без правки приказа. Для вида «мыло»
       * набор назначается всем открытым карточкам мыла.
       */
      createNormSet: (args: {
        cardId: string;
        name: string;
        kind?: 'workwear' | 'soap' | null;
        postTitle?: string | null;
        lines: Array<{ nomenclatureId: string; qty: number; wearMonths: number | null }>;
      }) => Promise<{ ok: true; id: string; assigned: number } | { ok: false; error: string }>;
      close: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      issue: (args: { cardId: string; warehouseId: string; docNo?: string; lines: Array<{ nomenclatureId: string; qty: number }> }) => Promise<
        { ok: true; documentId: string; entries: number } | { ok: false; error: string }
      >;
    };
    /**
     * Возврат СИЗ (миграция 0126): кладовщик отмечает «получил обратно» по строке
     * выдачи — отработал меньше года или уволился. Возврат НЕ отменяет выдачу и не
     * трогает норму: после новой выдачи срок носки считается заново от новой даты.
     */
    issueEntries: {
      markReturned: (args: { entryId: string; returnedAt?: number | null; wearPercent?: number | null }) => Promise<
        { ok: true; entryId: string; returnedAt: number | null; wearPercent: number | null } | { ok: false; error: string }
      >;
      /** Снятие отметки о возврате (кладовщик ошибся). Отметки нет — успех. */
      undoReturn: (args: { entryId: string }) => Promise<
        { ok: true; entryId: string; returnedAt: number | null; wearPercent: number | null } | { ok: false; error: string }
      >;
    };
    /** Отпуска сотрудника (фаза 2): источник сдвига сроков носки. */
    absences: {
      list: (args?: { employeeId?: string }) => Promise<
        { ok: true; rows: Array<{ id: string; employeeId: string; fromMs: number; toMs: number; kind: string }> } | { ok: false; error: string }
      >;
      create: (args: { employeeId: string; fromMs: number; toMs: number; kind?: string }) => Promise<
        { ok: true; id: string } | { ok: false; error: string }
      >;
      delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    /** Группы должностей (фаза 2): нормы группы транзитивно видны её людям. */
    groups: {
      list: () => Promise<
        { ok: true; rows: Array<{ id: string; name: string; membersCount: number; normsCount: number }> } | { ok: false; error: string }
      >;
      create: (args: { name: string }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      delete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      members: {
        get: (groupId: string) => Promise<{ ok: true; employeeIds: string[] } | { ok: false; error: string }>;
        set: (args: { groupId: string; employeeIds: string[] }) => Promise<{ ok: true; members: number } | { ok: false; error: string }>;
      };
      norms: {
        get: (groupId: string) => Promise<{ ok: true; normSetIds: string[] } | { ok: false; error: string }>;
        set: (args: { groupId: string; normSetIds: string[] }) => Promise<{ ok: true; norms: number } | { ok: false; error: string }>;
      };
    };
    /** Нормы сотрудника на сервере: личные и от групп (для показа «от группы»). */
    employees: {
      /** Вид карточки: нормы мыла не должны попадать в карточку спецодежды и наоборот. */
      normSets: (employeeId: string, kind?: 'workwear' | 'soap') => Promise<{ ok: true; personal: string[]; group: string[] } | { ok: false; error: string }>;
      /** Сотрудники СИЗ (PR-6): пикер читает реплику `erp_employee_cards` — тот же источник, что у отчётов. */
      list: () => Promise<
        | {
            ok: true;
            employees: Array<{
              id: string;
              fullName: string;
              personnelNo: string | null;
              roleCode: string | null;
              isActive: boolean;
            }>;
          }
        | { ok: false; error: string }
      >;
      /**
       * Личная карточка СИЗ по форме приложения №3 приказа Минтруда 767н. Реквизиты —
       * снимок на момент выдачи: ФИО и должность фиксируются так, как они были.
       */
      card: (employeeId: string) => Promise<
        | {
            ok: true;
            card: {
              id: string;
              employeeId: string;
              fullName: string | null;
              lastName: string | null;
              firstName: string | null;
              middleName: string | null;
              personnelNo: string | null;
              departmentId: string | null;
              departmentName: string | null;
              occupationId: string | null;
              postTitle: string | null;
              gender: 'M' | 'F' | null;
              height: string | null;
              sizeClothes: string | null;
              sizeShoes: string | null;
              sizeGloves: string | null;
              sizeHeadgear: string | null;
              sizeRespirator: string | null;
              sizeOd: string | null;
              sizeHands: string | null;
              hireDate: number | null;
              positionChangedDate: number | null;
              occupationNotes: string | null;
              issuedBy: string | null;
              preparedBy: string | null;
              preparedAt: number | null;
            };
            requisites: unknown | null;
          }
        | { ok: false; error: string }
      >;
      /** Правка реквизитов личной карточки (размеры, примечания, подписи). */
      updateCard: (args: { id: string; patch: Record<string, unknown> }) => Promise<
        { ok: true; card: unknown } | { ok: false; error: string }
      >;
    };
    // ── Приказ о СИЗ (Минтруд 767н) ───────────────────────────────────────────
    /** Справочник профессий приказа: код пункта приложения → наименование профессии. */
    occupations: {
      list: () => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              code: string;
              postTitle: string;
              tonKind: string;
              tonLabel: string | null;
              tonYear: number | null;
            }>;
          }
        | { ok: false; error: string }
      >;
    };
    /**
     * Подбор норм по должности: профессия → наборы норм (основной и зимний 766н).
     * Возвращает и предупреждение, если профессию опознать не удалось.
     */
    normsByPost: (args: { postTitle: string; gender?: string; season?: string }) => Promise<
      | {
          ok: true;
          occupation: { id: string; code: string; postTitle: string; tonKind: string; tonLabel: string | null; tonYear: number | null } | null;
          normSetIds: string[];
          normSets: Array<{ id: string; name: string; sourceKind: string | null; sourceLabel: string | null; season: string | null }>;
          warning: string | null;
        }
      | { ok: false; error: string }
    >;
    /**
     * Журнал приёмки СИЗ: факты выдачи + контекст нормы, плюс отчёт «невыданное».
     * Количество на год и срок носки стоят РАЗНЫМИ колонками — по решению владельца
     * от 05.11 это разные величины, и их смешение читается как «норма не выполнена».
     */
    journal: {
      list: (args: { fromMs?: number; toMs?: number; employeeId?: string | null }) => Promise<
        | {
            ok: true;
            rows: PpeJournalRow[];
            undelivered: PpeUndeliveredRow[];
            totalIssued: number;
            from: number;
            to: number;
          }
        | { ok: false; error: string }
      >;
    };
    /** Строки нормы для печати личной карточки (четыре колонки формы приложения №3). */    cardNormRows: (args: { normSetIds: string[] }) => Promise<
      | {
          ok: true;
          rows: Array<{
            /** id строки нормы — по нему кладовщик проставляет срок носки по позиции. */
            id: string;
            name: string;
            sourceLabel: string | null;
            unit: string | null;
            qty: number;
            wearKind: PpeWearKind | null;
            wearMonths: number | null;
            qtyText: string;
            /** Срок носки — отдельной величиной, с указанием, чей это выбор. */
            wearText: string;
            /** Сертификат позиции (миграция 0127): вид СИЗ. */
            certificate: string | null;
          }>;
        }
      | { ok: false; error: string }
    >;
    /** Шаблоны печатных форм: набор колонок и блоков, общие и личные. */
    printTemplates: {
      list: (args: { formKey: string }) => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              ownerId: string;
              formKey: string;
              name: string;
              layoutJson: string;
              isDefault: boolean;
              updatedAt: number;
              updatedBy: string | null;
            }>;
          }
        | { ok: false; error: string }
      >;
      save: (args: {
        id?: string;
        ownerId?: string;
        formKey: string;
        name: string;
        layoutJson: string;
        isDefault?: boolean;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      delete: (id: string) => Promise<{ ok: true; deleted: true } | { ok: false; error: string }>;
    };
    /**
     * Выгрузка для 1С: XLSX или CSV по ФИКСИРОВАННОЙ структуре (файл забирает
     * бухгалтер и загружает в свою 1С). Служебных идентификаторов в данных нет.
     */
    oneCExport: (args: {
      kind: 'norms' | 'issues';
      format: 'xlsx' | 'csv';
      fromMs?: number;
      toMs?: number;
      period?: string;
      who?: string;
    }) => Promise<{ ok: true; path: string; name: string } | { ok: false; error: string }>;
    /** Коллективная выдача (PR-3): черновик → распределение. */
    collectives: {
      list: (args?: { departmentId?: string }) => Promise<
        | {
            ok: true;
            rows: Array<{
              id: string;
              departmentId: string;
              warehouseId: string;
              documentId: string | null;
              distributedAt: number | null;
              linesCount: number;
              employeesCount: number;
            }>;
          }
        | { ok: false; error: string }
      >;
      get: (id: string) => Promise<
        | {
            ok: true;
            collective: {
              id: string;
              departmentId: string;
              warehouseId: string;
              documentId: string | null;
              distributedAt: number | null;
              lines: Array<{ id: string; employeeId: string; nomenclatureId: string; qty: number }>;
            };
          }
        | { ok: false; error: string }
      >;
      open: (args: {
        id?: string;
        departmentId: string;
        warehouseId: string;
        lines?: Array<{ employeeId: string; nomenclatureId: string; qty: number }>;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      distribute: (args: { collectiveId: string; docNo?: string }) => Promise<
        | { ok: true; documentId: string; entries: number; employees: number; alreadyDistributed: boolean }
        | { ok: false; error: string }
      >;
      close: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    /** Дежурные СИЗ: документ на подразделение набора, без персональных следов. */
    duty: {
      issue: (args: { normSetId: string; warehouseId: string; docNo?: string }) => Promise<
        { ok: true; documentId: string } | { ok: false; error: string }
      >;
    };
    /** Импорт Excel/1С (фаза 2): preview → apply; файл едет base64 внутри JSON. */
    import: {
      preview: (args: { filename: string; contentBase64: string }) => Promise<
        | {
            ok: true;
            previewId: string;
            expiresAt: number;
            sheets: { employees: string | null; issues: string | null };
            preview: {
              rows: Array<{
                line: number;
                sheet: string;
                kind: 'employee' | 'department' | 'absence' | 'issue';
                action: 'create' | 'update' | 'match' | 'exists' | 'conflict';
                ref: string;
                warnings: string[];
                error?: string;
              }>;
              summary: {
                employees: { create: number; update: number; match: number; conflict: number };
                departments: { create: number; match: number };
                absences: { create: number; skip: number; conflict: number };
                issues: { create: number; skip: number; conflict: number };
              };
            };
          }
        | { ok: false; error: string }
      >;
      apply: (args: { previewId: string; contentBase64: string; dryRun?: boolean }) => Promise<
        | {
            ok: true;
            report: {
              dryRun: boolean;
              employees: { created: string[]; updated: string[]; matched: number; conflict: number };
              departments: { created: string[]; matched: number };
              absences: { created: number; skipped: number; conflict: number };
              cards: { opened: number };
              entries: { created: number; skipped: number; conflict: number };
            };
          }
        | { ok: false; error: string }
      >;
    };
    /**
     * Остатки склада СИЗ по отчёту (выгрузка 1С «Остатки товаров»).
     * Preview → apply; файл едет base64 внутри JSON. Склад СИЗ — отдельная локация,
     * импорт — корректировка остатка, поэтому повтор того же отчёта остаток не удваивает.
     */
    stockImport: {
      preview: (args: { filename: string; contentBase64: string }) => Promise<
        | {
            ok: true;
            previewId: string;
            expiresAt: number;
            preview: {
              reportDate: number | null;
              title: string[];
              warehouse: { code: string; name: string; exists: boolean };
              rows: Array<{
                line: number;
                name: string;
                unit: string | null;
                reportQty: number;
                currentQty: number;
                delta: number;
                action: 'create' | 'match' | 'unchanged';
                nomenclatureId: string | null;
                note: string | null;
              }>;
              summary: { total: number; create: number; match: number; unchanged: number; changed: number };
            };
          }
        | { ok: false; error: string }
      >;
      apply: (args: { previewId: string; contentBase64: string }) => Promise<
        | {
            ok: true;
            report: {
              docNo: string | null;
              documentId: string | null;
              created: number;
              matched: number;
              unchanged: number;
              posted: number;
            };
          }
        | { ok: false; error: string }
      >;
    };
  };
  /**
   * Умолчания подписей (PR-5): чтение — из локальной pull-only реплики
   * (офлайн-подстановка в актах), запись — админской дверью REST.
   */
  signatureDefaults: {
    list: () => Promise<
      { ok: true; rows: Array<{ fieldKey: string; employeeId: string | null }> } | { ok: false; error: string }
    >;
    set: (args: { fieldKey: string; employeeId: string | null }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  };
  /**
   * Производственная программа (ПП): план производства на две недели/месяц.
   * Чтение — из локальной pull-only реплики (план доступен и без сети),
   * запись — серверной дверью REST (права `production_program.view` / `.edit`).
   */
  productionProgram: {
    list: () => Promise<
      { ok: true; rows: ProductionProgramDto[]; lines: ProductionProgramLineDto[] } | { ok: false; error: string }
    >;
    /**
     * План со строками С СЕРВЕРА. Реплика отстаёт на минуту, а замена набора строк
     * на сервере — полная: собирать набор по реплике значит снести чужую строку.
     */
    get: (id: string) => Promise<
      | { ok: true; row: ProductionProgramDto; lines: ProductionProgramLineDto[] }
      | { ok: false; error: string }
    >;
    create: (args: ProductionProgramSaveDto) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    /**
     * Правка шапки (PATCH): уходят ТОЛЬКО те поля, которые правил оператор.
     *
     * Поля, которых нет в объекте, сервер не трогает; `null` — очистка.
     */
    update: (args: ProductionProgramPatchDto & { id: string }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    saveRows: (args: { id: string; rows: ProductionProgramLineDraftDto[] }) => Promise<
      { ok: true; count: number } | { ok: false; error: string }
    >;
    /**
     * Ручная отметка оператора на строке плана ('attention' — особое внимание).
     *
     * Своя дверь: полная замена набора строк (saveRows) отметку НЕ трогает — иначе
     * правка, собранная по устаревшей реплике, затирала бы чужую отметку.
     */
    setRowOperatorNote: (args: { programId: string; rowId: string; mark: string | null }) => Promise<
      { ok: true; id: string; operatorNote: string | null } | { ok: false; error: string }
    >;
    remove: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    /**
     * Перенести выбранные строки на следующую половину месяца: программа
     * следующей половины того же цеха находится или создаётся на сервере.
     */
    moveRowsToNextPeriod: (args: { programId: string; rowIds: string[] }) => Promise<
      | { ok: true; targetProgramId: string; moved: number; targetCreated: boolean }
      | { ok: false; error: string }
    >;
    /**
     * Шаблон подписей ПП (промт КАРМАНА #120): общий для завода набор подписей,
     * который подставляют в новые программы.
     *
     * Живёт на сервере (таблица вне sync-контракта) — клиент ходит своей дверью.
     */
    listSignatureTemplates: () => Promise<
      { ok: true; rows: ProductionProgramSignatureTemplate[] } | { ok: false; error: string }
    >;
    /** Завести/править шаблон; `isDefault` — сделать шаблоном по умолчанию. */
    saveSignatureTemplate: (args: {
      id?: string | null;
      name: string;
      slots: string;
      isDefault?: boolean;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    /** Снять шаблон подписей. */
    deleteSignatureTemplate: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  };
  /**
   * Детский модуль: карточки детей сотрудников.
   * Чтение — из локальной pull-only реплики (список доступен и без сети),
   * запись — серверной дверью REST (права `children.view` / `children.edit`).
   */
  children: {
    list: () => Promise<{ ok: true; rows: ChildDto[] } | { ok: false; error: string }>;
    save: (args: ChildSaveDto & { id?: string | null }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
    remove: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  };
  /**
   * Организационный модуль: мероприятия и журнал выдачи подарков, призов, грамот.
   * Чтение — из локальной pull-only реплики, запись — серверной дверью REST
   * (права `organization.view` / `organization.edit`).
   */
  organization: {
    list: () => Promise<
      { ok: true; events: OrgEventDto[]; gifts: GiftRecordDto[] } | { ok: false; error: string }
    >;
    saveEvent: (args: OrgEventSaveDto & { id?: string | null }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
    removeEvent: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    saveGift: (args: GiftRecordSaveDto & { id?: string | null }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
    removeGift: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  };
  /**
   * Модуль печатных форм: шаблоны форм и документы.
   * Читаются и пишутся по REST (таблицы вне sync-контракта) — как шаблоны печати СИЗ.
   */
  printForms: {
    templates: {
      list: (args?: { entityKey?: string }) => Promise<
        { ok: true; rows: PrintTemplateRow[] } | { ok: false; error: string }
      >;
      save: (args: {
        id?: string;
        ownerId?: 'shared' | 'personal';
        entityKey: string;
        formKey?: string;
        name: string;
        layoutJson: string;
        isDefault?: boolean;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      delete: (id: string) => Promise<{ ok: true; deleted: true } | { ok: false; error: string }>;
    };
    documents: {
      list: (args?: { scope?: 'inbox' | 'sent' | 'drafts' }) => Promise<
        { ok: true; rows: PrintDocumentDto[] } | { ok: false; error: string }
      >;
      incomingCount: () => Promise<{ ok: true; count: number } | { ok: false; error: string }>;
      create: (args: {
        entityKey: string;
        formKey?: string;
        templateId?: string | null;
        title: string;
        valuesJson?: string;
        layoutJson?: string;
        note?: string;
        recipientId?: string | null;
        recipientUsername?: string | null;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      send: (args: {
        id: string;
        recipientId?: string | null;
        recipientUsername: string;
        note?: string;
      }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      decide: (args: { id: string; decision: 'accepted' | 'rejected'; note?: string }) => Promise<
        { ok: true; id: string } | { ok: false; error: string }
      >;
      delete: (id: string) => Promise<{ ok: true; deleted: true } | { ok: false; error: string }>;
    };
  };
  /**
   * Рекламации двигателя: очередь заездов по рекламации (1-я, 2-я, 3-я …).
   * Запись — серверной дверью REST (права `engines.view` / `engines.edit`).
   *
   * Чтение — С СЕРВЕРА: серверная дверь «заменяет очередь», и пустой ответ
   * отстающей локальной реплики выглядел бы как «рекламаций нет» → сохранение пустой
   * формы снесло бы рекламацию на сервере (жалоба владельца 11.11.2026, Е02АТ5382).
   * `source` говорит, откуда взяты строки: 'server' — подтверждено сервером, 'replica' —
   * офлайн-копия (отстаёт; пустую очередь по ней сохранять нельзя).
   */
  engineReclamations: {
    list: (engineId: string) => Promise<
      { ok: true; rows: EngineReclamationDto[]; source: 'server' | 'replica' } | { ok: false; error: string }
    >;
    save: (args: {
      engineId: string;
      rows: Array<{
        id?: string | null;
        queueNo: number;
        acceptedAt?: number | null;
        shippedAt?: number | null;
        /** Договор заезда — свой у каждого заезда (владелец 19.11.2026). */
        contractId?: string | null;
        /** Контрагент заезда (заказчик/поставщик) — запасной путь, если договора нет. */
        customerId?: string | null;
        /** Накладные заезда (номера). */
        arrivalInvoice?: string | null;
        shipmentInvoice?: string | null;
        customerReason?: string | null;
        actualDefect?: string | null;
        defectNature?: string | null;
        actNumber?: string | null;
        actDate?: number | null;
        comment?: string | null;
      }>;
      /** Даты основного цикла — для гейта «заезды не пересекаются». */
      mainArrivalDate?: number | null;
      mainShippingDate?: number | null;
      /**
       * Подтверждение очистки: пустая очередь без этого флага НЕ удаляет рекламацию на
       * сервере (жалоба владельца 11.11.2026, Е02АТ5382 — клиент с отставшей репликой
       * прислал пустую очередь и снёс запись, которую только что записал).
       */
      clear?: boolean;
      /**
       * Что клиент видел при загрузке очереди: снимать можно только эти строки —
       * иначе сохранение устаревшей формы снесло бы рекламацию, добавленную другим
       * оператором.
       */
      knownIds?: string[];
      /**
       * Ответ — итоговая очередь с id строк. Клиент не должен перечитывать локальную
       * реплику сразу после сохранения: она отстаёт от сервера (pull ещё не пришёл),
       * и вкладка показывала бы пустую очередь — «не сохраняется».
       *
       * `stages` — что сделала материализация приёмки по рекламации в истории ремонта
       * (заведено/переписано/снято строк этапа и отказы гейтов). `cleared: false` — сервер
       * НЕ очистил очередь (пустой список без подтверждения) — клиент покажет это.
       */
    }) => Promise<
      | {
          ok: true;
          count: number;
          rows: EngineReclamationDto[];
          cleared?: boolean;
          stages?: { created: number; updated: number; removed: number; errors: string[] };
        }
      | { ok: false; error: string }
    >;
  };
  /**
   * Реестр заездов двигателя (этап A): один заезд — одна карточка списка.
   * Чтение из локальной реплики (server-write / pull-only); без engineId — все живые
   * заезды для списка, с engineId — заезды одного двигателя.
   */
  engineVisits: {
    list: (engineId?: string | null) => Promise<
      { ok: true; rows: EngineVisitRecord[] } | { ok: false; error: string }
    >;
  };
  /**
   * Реестр экземпляров деталей (этап B): серверный приход с дефектовки/склада/выпуска,
   * клиент читает локальную реплику; поиск по серийному номеру — глобальный.
   */
  partInstances: {
    list: (args?: {
      query?: string | null;
      status?: string | null;
      nomenclatureId?: string | null;
      lotId?: string | null;
    }) => Promise<{ ok: true; rows: PartInstanceRecord[] } | { ok: false; error: string }>;
    events: (instanceId: string) => Promise<
      { ok: true; rows: PartInstanceEventRecord[] } | { ok: false; error: string }
    >;
    setLot: (args: { instanceId: string; lotId: string | null }) => Promise<
      { ok: true; id: string; lotId: string | null } | { ok: false; error: string }
    >;
  };
  /**
   * Сборка заезда (этап C): строки «собран из деталей». Серверная дверь (REST) —
   * резерв → установка → снятие; список читается с сервера (не из реплики).
   */
  assemblyLines: {
    list: (args?: { visitId?: string | null; engineId?: string | null; status?: string | null }) => Promise<
      { ok: true; rows: AssemblyLineRecord[] } | { ok: false; error: string }
    >;
    reserve: (args: {
      visitId: string;
      nomenclatureId?: string | null;
      partInstanceId?: string | null;
      qty?: number;
      note?: string | null;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    install: (lineId: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    cancel: (lineId: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    uninstall: (args: { lineId: string; target?: 'in_fund' | 'scrapped' }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
  };
  /**
   * Партии деталей по позиции договора: одна карточка на позицию, приходы копятся
   * в ней, готовность — количеством по этапам. Серверная дверь (REST), как сборка.
   */
  partLots: {
    list: (args?: { contractId?: string | null; search?: string | null }) => Promise<
      { ok: true; rows: PartLotRecord[] } | { ok: false; error: string }
    >;
    get: (lotId: string) => Promise<
      { ok: true; lot: PartLotRecord; movements: PartLotMovementRecord[] } | { ok: false; error: string }
    >;
    receipt: (args: {
      lotId?: string | null;
      contractId?: string | null;
      contractSection?: string | null;
      nomenclatureId: string;
      qty: number;
      occurredAt?: number | null;
      documentRef?: string | null;
      note?: string | null;
      plannedQty?: number | null;
      createNew?: boolean;
    }) => Promise<{ ok: true; lot: PartLotRecord; created: boolean } | { ok: false; error: string }>;
    move: (args: {
      lotId: string;
      fromState: string;
      toState: string;
      qty: number;
      occurredAt?: number | null;
      documentRef?: string | null;
      note?: string | null;
    }) => Promise<{ ok: true; lot: PartLotRecord } | { ok: false; error: string }>;
    updatePlan: (args: { lotId: string; plannedQty: number; note?: string | null }) => Promise<
      { ok: true; lot: PartLotRecord } | { ok: false; error: string }
    >;
    contractReport: (contractId: string) => Promise<
      { ok: true; rows: PartLotReportRow[]; total: PartLotReportRow } | { ok: false; error: string }
    >;
  };
  /** Этапы работ: узлы — REST-справочник сервера; строки — записи истории ремонта (`operations`). */
  workSheets: {
    types: {
      list: (args?: { includeArchived?: boolean }) => Promise<{ ok: true; rows: WorkSheetType[] } | { ok: false; error: string }>;
      upsert: (args: {
        id?: string;
        code?: string;
        name: string;
        workshopId?: string | null;
        completesRepair?: boolean;
        columns?: unknown[];
        sortOrder?: number;
        /** `updatedAt` узла, каким его открыл редактор: чужую правку не затираем молча. */
        expectedUpdatedAt?: number;
      }) => Promise<{ ok: true; row: WorkSheetType } | { ok: false; error: string }>;
      archive: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      restore: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    rows: {
      /** `truncated` — упёрлись в потолок выборки: показано не всё, счётчик «Всего» неполон. */
      list: (args?: {
        sinceMs?: number | null;
        typeCode?: string | null;
      }) => Promise<{ ok: true; rows: WorkSheetRow[]; truncated?: boolean } | { ok: false; error: string }>;
      /** Один этап работ по id — для его карточки. */
      get: (id: string) => Promise<{ ok: true; row: WorkSheetRow } | { ok: false; error: string }>;
      /**
       * Поиск строк для Ctrl+K: отдаёт готовые хиты палитры. Канал живёт в namespace
       * `workSheets:`, а не в `search:` — так секционный гейт «Производство» приезжает сам,
       * и поиск не становится обходом раздела.
       */
      search: (args: { q: string; limit?: number }) => Promise<
        { ok: true; hits: GlobalSearchHit[] } | { ok: false; error: string }
      >;
      /** id этапа работ генерирует клиент; правка приходит с тем же id (upsert). */
      save: (args: {
        id: string;
        engineId: string;
        type: Pick<WorkSheetType, 'id' | 'code' | 'name' | 'completesRepair' | 'columns' | 'workshopId'>;
        atMs: number;
        workshopId?: string | null;
        /** Имя цеха на момент записи — снимок в строку, чтобы она читалась без справочника. */
        workshopName?: string | null;
        note?: string | null;
        values: Record<string, unknown>;
        /**
         * Осознанный повторный проход: оператор ответил на гейт дублей «двигатель вернулся на
         * этот этап». Без него строка, совпавшая с уже внесённой по (двигатель, вид работ,
         * день), не пишется — возвращается `duplicate`, и вопрос задаёт интерфейс.
         */
        repeatPass?: number | null;
        repeatReason?: string | null;
        /**
         * Галочка «Возврат» из карточки: `true` — пометить (номер посчитает main),
         * `false` — снять пометку, `undefined` — не трогать (правка не разжаловывает).
         */
        repeat?: boolean;
      }) => Promise<
        | { ok: true; id: string; created: boolean; repair: { applied: boolean; reason?: string } | null }
        | {
            ok: false;
            error: string;
            /**
             * Отказ именно по дублю. Наличие поля — сигнал интерфейсу поднять гейт, а не
             * показать красную ошибку: совпадение не ошибка, а вопрос к человеку.
             */
            duplicate?: { refs: WorkSheetDuplicateRef[]; nextPass: number; typeName: string; atMs: number };
          }
      >;
      /**
       * `rollbackRepair` — снять «Отремонтирован», если его поставила ЭТА строка (решение
       * оператора, спрашивается вторым вопросом). `repairRolledBack` — что вышло на деле:
       * значение, изменённое после строки кем-то ещё, не откатывается.
       */
      delete: (
        id: string,
        opts?: { rollbackRepair?: boolean },
      ) => Promise<{ ok: true; repairRolledBack?: boolean; reason?: string } | { ok: false; error: string }>;
    };
    /**
     * Строки единого списка этапов (план unified-repair-stages): читаются и
     * пишутся из карточки двигателя, права те же, что у строк работ
     * (`work_sheets.edit`), секция `workSheets:` — та же.
     */
    stages: {
      templates: {
        /** Сервер, при отказе — статика шага 1 (`source: 'fallback'`). */
        list: (args?: { includeArchived?: boolean }) => Promise<
          { ok: true; templates: RepairStageTemplate[]; source: 'server' | 'fallback' } | { ok: false; error: string }
        >;
        upsert: (args: {
          id?: string;
          code?: string;
          name: string;
          autoFrom?: string | null;
          sideBranch?: boolean;
          sortOrder?: number;
          expectedUpdatedAt?: number;
        }) => Promise<{ ok: true; row: RepairStageTemplate } | { ok: false; error: string }>;
        archive: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
        restore: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
        /** Порядок массива — новый порядок линейки (шаг 5: drag-and-drop). */
        reorder: (ids: string[]) => Promise<{ ok: true; updated: number } | { ok: false; error: string }>;
        /**
         * Слияние дублей (PR-J): все stage-строки с кодом source переезжают на target
         * через журнал (writeSyncChanges), исходный этап уходит в архив.
         * dryRun — только посчитать строки без записи.
         */
        merge: (args: { sourceId: string; targetId: string; dryRun?: boolean }) => Promise<
          | { ok: true; moved: number; sourceCode: string; targetCode: string; dryRun: boolean }
          | { ok: false; error: string }
        >;
        /** Жёсткое удаление этапа без строк истории (код освобождается). Со строками — отказ. */
        remove: (id: string) => Promise<
          | { ok: true; deletedCode: string }
          | { ok: false; error: string }
        >;
      };
      list: (engineId: string) => Promise<{ ok: true; rows: RepairStageRow[] } | { ok: false; error: string }>;
      /**
       * Последние этапы пачкой для диалога массового добавления: один запрос вместо
       * `list` на каждый двигатель. Ключ — id двигателя; нет ключа — этапов с датой нет.
       */
      lastMarks: (engineIds: string[]) => Promise<
        | {
            ok: true;
            marks: Record<string, { lastStageCode: string | null; lastStageAt: number | null; hasScrapBranch: boolean }>;
          }
        | { ok: false; error: string }
      >;
      save: (args: SaveRepairStageInput) => Promise<SaveRepairStageResult>;
      remove: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      /**
       * Погашенные этапы двигателя: те, что исчезли из истории (сняли дату карточки),
       * но остались в базе. Видны с пометкой «почему исчезли», и их можно вернуть.
       */
      deleted: (engineId: string) => Promise<{ ok: true; rows: RepairStageRow[] } | { ok: false; error: string }>;
      /** Вернуть погашенный этап в историю ремонта (право — как у снятия этапа). */
      restore: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      /**
       * Перенос этапов при перебивке номера (программа владельца, п.4): срез
       * «от укладки вала и выше» переезжает на другой двигатель, источник гасится,
       * обе истории получают записи о переносе. Право — `engines.edit` (действие
       * карточки, а не строки работ).
       */
      transfer: (args: { sourceEngineId: string; targetEngineId: string; sourceLabel: string; targetLabel: string }) => Promise<
        | { ok: true; moved: Array<{ code: string; name: string; at: number | null }>; sourceMarkerId: string; targetMarkerId: string }
        | { ok: false; error: string }
      >;
    };
  };
  /**
   * Платежи договоров — строгая реплика (план contract-payments-strict-2026-10).
   * Канал живёт в namespace `contractPayments:`, секционный гейт «Договоры»
   * приезжает префиксом (sectionGate), запись требует editor.
   */
  contractPayments: {
    get: (contractId: string) => Promise<{ ok: true; payments: ContractPayments } | { ok: false; error: string }>;
    save: (args: { contractId: string; next: ContractPayments }) => Promise<
      { ok: true; payments: ContractPayments } | { ok: false; error: string }
    >;
  };
  /**
   * Контрагенты — строгая реплика + REST-двери (план contract-cutover-2026-10, C2).
   * Строка в snake_case — форма серверной двери; updated_at — для фолбэка на EAV.
   */
  contracts: {
    counterparty: {
      get: (id: string) => Promise<
        | { ok: true; row: CounterpartyStrictRow | null }
        | { ok: false; error: string }
      >;
      /** Список контрагентов из строгой реплики — список и карточка читают одно и то же. */
      list: () => Promise<
        | { ok: true; rows: CounterpartyStrictRow[] }
        | { ok: false; error: string }
      >;
      save: (args: { id: string; fields: Record<string, unknown> }) => Promise<
        { ok: true; row: CounterpartyStrictRow } | { ok: false; error: string }
      >;
      create: (args: { id?: string; fields: Record<string, unknown> }) => Promise<
        { ok: true; row: CounterpartyStrictRow; existing?: boolean } | { ok: false; error: string }
      >;
    };
    contract: {
      get: (id: string) => Promise<
        | { ok: true; row: ContractStrictRow | null }
        | { ok: false; error: string }
      >;
      /** Список договоров из строгой реплики — список и карточка читают одно и то же. */
      list: () => Promise<
        | { ok: true; rows: ContractStrictListRow[] }
        | { ok: false; error: string }
      >;
      save: (args: { id: string; fields: Record<string, unknown> }) => Promise<
        { ok: true; row: ContractStrictRow } | { ok: false; error: string }
      >;
      create: (args: { id?: string; fields: Record<string, unknown> }) => Promise<
        { ok: true; row: ContractStrictRow } | { ok: false; error: string }
      >;
    };
  };
  tools: {
    list: (args?: { q?: string }) => Promise<{ ok: true; tools: ToolListItem[] } | { ok: false; error: string }>;
    get: (id: string) => Promise<{ ok: true; tool: ToolDetails } | { ok: false; error: string }>;
    create: () => Promise<{ ok: true; tool: ToolDetails } | { ok: false; error: string }>;
    setAttr: (args: { toolId: string; code: string; value: unknown }) => Promise<{ ok: true } | { ok: false; error: string }>;
    delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    exportPdf: (toolId: string) => Promise<
      { ok: true; contentBase64: string; fileName: string; mime: string } | { ok: false; error: string }
    >;
    /** Подразделение текущего оператора — им ограничена видимость инструментов не-админам. */
    scope: () => Promise<{ ok: true; departmentId: string | null } | { ok: false; error: string }>;
    movements: {
      list: (toolId: string) => Promise<{ ok: true; movements: ToolMovementItem[] } | { ok: false; error: string }>;
      listAll: () => Promise<{ ok: true; movements: ToolMovementItem[] } | { ok: false; error: string }>;
      add: (args: {
        toolId: string;
        movementAt: number;
        mode: 'received' | 'returned';
        employeeId?: string | null;
        confirmed?: boolean;
        confirmedById?: string | null;
        comment?: string | null;
      }) => Promise<{ ok: true } | { ok: false; error: string }>;
      update: (args: {
        id: string;
        toolId: string;
        movementAt: number;
        mode: 'received' | 'returned';
        employeeId?: string | null;
        confirmed?: boolean;
        confirmedById?: string | null;
        comment?: string | null;
      }) => Promise<{ ok: true } | { ok: false; error: string }>;
      delete: (args: { id: string; toolId: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    };
    properties: {
      list: () => Promise<{ ok: true; items: ToolPropertyListItem[] } | { ok: false; error: string }>;
      get: (id: string) => Promise<{ ok: true; property: ToolDetails } | { ok: false; error: string }>;
      create: () => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
      setAttr: (args: { id: string; code: string; value: unknown }) => Promise<{ ok: true } | { ok: false; error: string }>;
      delete: (id: string) => Promise<{ ok: true } | { ok: false; error: string }>;
      /** Значения этого свойства, уже встречавшиеся у видимых инструментов (подсказки ввода). */
      valueHints: (propertyId: string) => Promise<{ ok: true; values: string[] } | { ok: false; error: string }>;
    };
    catalog: {
      list: () => Promise<{ ok: true; items: ToolCatalogItem[] } | { ok: false; error: string }>;
      create: (args: { name: string }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    };
    employees: {
      list: (args?: { departmentId?: string | null }) => Promise<
        | { ok: true; employees: Array<{ id: string; label: string; departmentId: string | null }> }
        | { ok: false; error: string }
      >;
    };
    report: (args: {
      startMs?: number | null;
      endMs?: number | null;
      nameQuery?: string | null;
      propertyId?: string | null;
      propertyValue?: string | null;
      location?: 'store' | 'in_use' | 'unknown' | null;
    }) => Promise<
      | {
          ok: true;
          rows: Array<{
            toolId: string;
            toolNumber?: string;
            name?: string;
            serialNumber?: string;
            departmentId?: string | null;
            departmentName?: string | null;
            lastMovementAt?: number | null;
            lastMovementMode?: 'received' | 'returned' | null;
            location: 'store' | 'in_use' | 'unknown';
          }>;
          totals: { total: number; store: number; inUse: number; unknown: number };
        }
      | { ok: false; error: string }
    >;
  };
  parts: {
    list: (args?: { q?: string; limit?: number; offset?: number; engineBrandId?: string; templateId?: string }) => Promise<
      | {
          ok: true;
          parts: Array<{
            id: string;
            name?: string;
            article?: string;
            templateId?: string;
            templateName?: string;
            dimensions?: PartDimension[];
            brandLinks?: PartEngineBrandLink[];
            contractId?: string;
            statusFlags?: Partial<Record<StatusCode, boolean>>;
            attachmentPreviews?: Array<{ id: string; name: string; mime: string | null }>;
            updatedAt: number;
            createdAt: number;
          }>;
        }
      | { ok: false; error: string }
    >;
    get: (partId: string) => Promise<
      | {
          ok: true;
          part: {
            id: string;
            createdAt: number;
            updatedAt: number;
            brandLinks?: PartEngineBrandLink[];
            attributes: Array<{
              id: string;
              code: string;
              name: string;
              dataType: string;
              value: unknown;
              isRequired: boolean;
              sortOrder: number;
              metaJson?: unknown;
            }>;
          };
        }
      | { ok: false; error: string }
    >;
    create: (args?: { attributes?: Record<string, unknown> }) => Promise<
      | {
          ok: true;
          part: { id: string; createdAt: number; updatedAt: number };
        }
      | { ok: false; error: string }
    >;
    partBrandLinks: {
      list: (args: { partId?: string; engineBrandId?: string }) => Promise<
        | {
            ok: true;
            brandLinks: PartEngineBrandLink[];
          }
        | { ok: false; error: string }
      >;
      upsert: (args: {
        partId: string;
        linkId?: string;
        engineBrandId: string;
        assemblyUnitNumber: string;
        quantity: number;
      }) => Promise<
        | {
            ok: true;
            linkId: string;
          }
        | { ok: false; error: string }
      >;
      delete: (args: { partId: string; linkId: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    };
    createAttributeDef: (args: {
      code: string;
      name: string;
      dataType: 'text' | 'number' | 'boolean' | 'date' | 'json' | 'link';
      isRequired?: boolean;
      sortOrder?: number;
      metaJson?: string | null;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    updateAttribute: (args: { partId: string; attributeCode: string; value: unknown }) => Promise<
      { ok: true; queued?: boolean; changeRequestId?: string } | { ok: false; error: string }
    >;
    delete: (partId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    getFiles: (partId: string) => Promise<{ ok: true; files: unknown[] } | { ok: false; error: string }>;
  };
  warehouse: {
    lookupsGet: () => Promise<{ ok: true; lookups: WarehouseLookups } | { ok: false; error: string }>;
    /** B5b-2: создание складских справочников через серверную дверь (онлайн). */
    nomenclatureGroupCreate: (args: { name: string; kind?: string | null }) => Promise<WarehouseDictionaryCreateResult>;
    unitCreate: (args: { name: string; shortCode?: string | null }) => Promise<WarehouseDictionaryCreateResult>;
    writeoffReasonCreate: (args: { name: string; code?: string | null; reasonClass?: string | null }) => Promise<WarehouseDictionaryCreateResult>;
    analyticsEngineOutput: (args?: {
      metric?: EngineOutputMetric;
      bucket?: AnalyticsBucket;
      from?: string;
      to?: string;
      workshopId?: string;
    }) => Promise<{ ok: true; result: EngineOutputResult } | { ok: false; error: string }>;
    nomenclatureItemTypesList: () => Promise<{ ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string }>;
    nomenclatureItemTypeUpsert: (args: Record<string, unknown>) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclatureItemTypeDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclaturePropertiesList: () => Promise<{ ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string }>;
    nomenclaturePropertyUpsert: (args: Record<string, unknown>) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclaturePropertyDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclatureTemplatesList: () => Promise<{ ok: true; rows: Array<Record<string, unknown>> } | { ok: false; error: string }>;
    nomenclatureTemplateUpsert: (args: Record<string, unknown>) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclatureTemplateDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclatureGroupCounts: (args?: {
      search?: string;
      itemType?: string;
      directoryKind?: string;
    }) => Promise<
      | { ok: true; rows: Array<{ groupId: string | null; groupName: string; count: number }> }
      | { ok: false; error: string }
    >;
    stockBalancesByWorkshop: (args: {
      workshopId: string;
      nomenclatureIds: string[];
    }) => Promise<
      | {
          ok: true;
          workshopId: string;
          warehouseId: string;
          balances: Record<string, { onHand: number }>;
        }
      | { ok: false; error: string }
    >;
    nomenclatureList: (args?: {
      id?: string;
      search?: string;
      itemType?: NomenclatureItemType;
      directoryKind?: string;
      directoryRefId?: string;
      groupId?: string;
      isActive?: boolean;
      limit?: number;
      offset?: number;
    }) => Promise<
      | { ok: true; rows: WarehouseNomenclatureListItem[]; hasMore?: boolean }
      | { ok: false; error: string }
    >;
    nomenclatureUpsert: (args: {
      id?: string;
      code: string;
      name: string;
      itemType?: NomenclatureItemType;
      groupId?: string | null;
      unitId?: string | null;
      barcode?: string | null;
      minStock?: number | null;
      maxStock?: number | null;
      sku?: string | null;
      category?: string | null;
      directoryKind?: string | null;
      directoryRefId?: string | null;
      /**
       * Имя карточки-источника. Клиент заводит её локально (sqlite + ledger-push), а позицию
       * создаёт REST'ом — сервер источник ещё не видит и без этого поля отвечает
       * «Источник … не найден», оставляя карточку сиротой без позиции. По имени сервер
       * заводит строку `directory_*` сам, а приехавшая синхронизацией запись ложится в неё
       * по тому же id.
       */
      directoryRefName?: string | null;
      defaultBrandId?: string | null;
      isSerialTracked?: boolean;
      defaultWarehouseId?: string | null;
      specJson?: string | null;
      /** Block D of v1.22.0: native column for BOM component type id (migration 0053). */
      componentTypeId?: string | null;
      /** Обобщённая позиция (migration 0096): id родителя; null — снять; не передавать — не трогать. */
      parentNomenclatureId?: string | null;
      /** Сертификат позиции (migration 0127): «свой сертификат» — вид СИЗ. */
      certificate?: string | null;
      isActive?: boolean;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    nomenclatureDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    /** Разбор дублей номенклатуры-деталей: полное сканирование НА СЕРВЕРЕ. */
    partsDedupeAnalyze: () => Promise<WarehousePartsDedupeAnalyzeResult>;
    partsDedupeMerge: (args: { survivorId: string; mergedIds: string[] }) => Promise<WarehousePartsDedupeMergeResult>;
    stockList: (args?: {
      warehouseId?: string;
      nomenclatureId?: string;
      search?: string;
      /** Тумблер «≈ Похожие»: без него поиск ищет только точное совпадение введённого. */
      similar?: boolean;
      lowStockOnly?: boolean;
      /**
       * Срез «Продукция на заводе» (Э6.1c): только остатки позиций-зеркал карточек
       * изделий (`directory_kind='product'`). Отдельного счётчика в карточке нет:
       * остаток изделия живёт на его складской позиции.
       */
      productOnly?: boolean;
      limit?: number;
      offset?: number;
    }) => Promise<
      | {
          ok: true;
          rows: WarehouseStockListItem[];
          hasMore?: boolean;
          /**
           * Источник чтения: `remote` — с сервера, `local` — с локальной реплики (сервер был
           * недоступен). Клиенту это нужно, чтобы НЕ сравнивать «до/после» по отставшей
           * реплике (промт КАРМАНА #483: частичное исполнение должно быть видно поимённо,
           * а не выдумано).
           */
          meta?: { dataSource?: 'remote' | 'local'; isStale?: boolean; lastSyncedAt?: number | null };
        }
      | { ok: false; error: string }
    >;
    documentsList: (args?: {
      status?: string;
      docType?: WarehouseDocumentType;
      /** Не возвращать отменённые документы (если в фильтре не выбран явно статус «Отменён»). */
      excludeCancelled?: boolean;
      /** Показывать только документы с этими статусами (имеет приоритет над status/excludeCancelled). */
      statusIn?: string[];
      fromDate?: number;
      toDate?: number;
      search?: string;
      warehouseId?: string;
      limit?: number;
      offset?: number;
    }) => Promise<{ ok: true; rows: WarehouseDocumentListItem[]; hasMore?: boolean } | { ok: false; error: string }>;
    documentGet: (id: string) => Promise<{ ok: true; document: WarehouseDocumentDetails } | { ok: false; error: string }>;
    /**
     * Создание/правка документа. Сервер недоступен — команда НЕ теряется, а ложится в
     * warehouse_command_outbox: тогда `queued: true` + `clientOperationId`, а `warning`
     * несёт причину офлайна. `ok: true` в обоих случаях — очередь это успех, не отказ.
     */
    documentCreate: (args: WarehouseDocumentUpsertInput) => Promise<
      | { ok: true; id: string; queued: boolean; clientOperationId?: string; warning?: string }
      | { ok: false; error: string }
    >;
    documentPlan: (id: string) => Promise<{ ok: true; id: string; planned?: boolean } | { ok: false; error: string }>;
    documentPost: (arg: string | { id: string; expectedUpdatedAt?: number }) => Promise<{ ok: true; id: string; posted?: boolean; queued?: boolean } | { ok: false; error: string }>;
    repairFundIntake: (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) => Promise<
      | { ok: true; posted: number; addedQty: number; nomenclatureCount: number; unchanged: boolean; documentId: string | null; skippedNoNom?: number }
      | { ok: false; error: string }
    >;
    repairFundIntakePreview: (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) => Promise<
      | { ok: true; pendingQty: number; pendingPositions: number; skippedNoNom: number }
      | { ok: false; error: string }
    >;
    scrapIntake: (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) => Promise<
      | { ok: true; posted: number; addedQty: number; nomenclatureCount: number; unchanged: boolean; documentId: string | null; skippedNoNom?: number }
      | { ok: false; error: string }
    >;
    scrapIntakePreview: (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) => Promise<
      | { ok: true; pendingQty: number; pendingPositions: number; skippedNoNom: number }
      | { ok: false; error: string }
    >;
    /**
     * Промт КАРМАНА #483: обратное складское движение «утиль → ремонтный фонд».
     *
     * Деталь сначала выходит из локации «утиль» и только потом ложится в ремонтный фонд.
     * Отказ сервера приходит словами (`error`) — молчаливых отказов нет; при частичном
     * исполнении видно числа (`posted`, `movedQty`, `skippedNoNom`).
     */
    scrapReturnToRepairFund: (args: { engineId: string; items: Array<{ partId: string; partLabel: string; qty: number }> }) => Promise<
      | { ok: true; posted: number; movedQty: number; nomenclatureCount: number; unchanged: boolean; documentId: string | null; skippedNoNom?: number }
      | { ok: false; error: string }
    >;
    /** Промт КАРМАНА #483: read-only замер расхождений «фонд ↔ утиль» по номенклатуре. */
    scrapFundDiscrepancies: () => Promise<
      | {
          ok: true;
          checkedAt: number;
          discrepancies: Array<{
            nomenclatureId: string;
            partLabel: string;
            engineIds: string[];
            fundQty: number;
            scrapQty: number;
            movedQty: number;
            qty: number;
          }>;
          totalQty: number;
          totalPositions: number;
        }
      | { ok: false; error: string }
    >;
    repairFundCaptureInstances: (args: {
      engineId: string;
      instances: Array<{ partId: string; partLabel: string; stampedNumber: string; classification: string }>;
    }) => Promise<
      | {
          ok: true;
          added: number;
          updated: number;
          unchanged: number;
          total: number;
          instances: Array<RepairFundInstancePayload & { operationId: string }>;
          skippedNoNom?: number;
        }
      | { ok: false; error: string }
    >;
    repairFundSetInstanceRepaired: (args: { operationId: string; repaired: boolean }) => Promise<
      | { ok: true; changed: boolean; instances: Array<RepairFundInstancePayload & { operationId: string }> }
      | { ok: false; error: string }
    >;
    documentCancel: (
      arg: string | { id: string; expectedUpdatedAt?: number },
    ) => Promise<{ ok: true; id: string; status: string; queued?: boolean } | { ok: false; error: string }>;
    documentReverse: (
      arg: string | { id: string; expectedUpdatedAt?: number },
    ) => Promise<{ ok: true; id: string; docNo: string } | { ok: false; error: string }>;
    assemblyBomList: (args?: {
      engineBrandId?: string;
      engineBrandIds?: string[];
      engineNomenclatureId?: string;
      status?: string;
    }) => Promise<{ ok: true; rows: EngineAssemblyBomListItem[] } | { ok: false; error: string }>;
    repairNormList: (args?: { engineBrandId?: string; status?: string }) => Promise<
      { ok: true; rows: RepairNormSetSummary[] } | { ok: false; error: string }
    >;
    defectConduct: (args: import('../domain/defectLifecycle.js').DefectConductRequest) => Promise<
      | { ok: true; unchanged: boolean; version: import('../domain/defectLifecycle.js').DefectConductedVersionSummary }
      | { ok: false; error: string }
    >;
    defectVersions: (engineId: string) => Promise<
      | { ok: true; versions: import('../domain/defectLifecycle.js').DefectConductedVersionSummary[] }
      | { ok: false; error: string }
    >;
    defectHistory: (engineId: string) => Promise<
      | { ok: true; events: import('../domain/defectLifecycle.js').DefectPartHistoryEvent[] }
      | { ok: false; error: string }
    >;
    defectAvailableInstances: (nomenclatureIds: string[]) => Promise<
      | { ok: true; instances: import('../domain/defectLifecycle.js').DefectPartInstanceSummary[] }
      | { ok: false; error: string }
    >;
    defectIssuedInstances: (engineId: string) => Promise<
      | { ok: true; instances: import('../domain/defectLifecycle.js').DefectPartInstanceSummary[] }
      | { ok: false; error: string }
    >;
    repairNormGet: (id: string) => Promise<{ ok: true; normSet: RepairNormSetDetails } | { ok: false; error: string }>;
    repairNormUpsert: (args: RepairNormSetInput) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    assemblyPlanResolve: (args: { engineId: string; bomId?: string }) => Promise<AssemblyPlanResolution>;
    assemblyBomSchemaGet: () => Promise<{ ok: true; schema: WarehouseBomRelationSchema; updatedAt: number } | { ok: false; error: string }>;
    assemblyBomSchemaSet: (args: {
      schema: WarehouseBomRelationSchema;
      renames?: Array<{ fromTypeId: string; toTypeId: string }>;
    }) => Promise<{ ok: true; schema: WarehouseBomRelationSchema; updatedAt: number; renamedLineCount?: number } | { ok: false; error: string }>;
    assemblyBomSchemaUsageGet: () => Promise<{ ok: true; rows: WarehouseBomRelationTypeUsage[] } | { ok: false; error: string }>;
    assemblyBomGet: (id: string) => Promise<{ ok: true; bom: EngineAssemblyBomDetails } | { ok: false; error: string }>;
    assemblyBomUpsert: (args: EngineAssemblyBomUpsertInput) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    assemblyBomDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    assemblyBomActivateDefault: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    assemblyBomArchive: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    assemblyBomHistory: (args: { engineBrandId: string }) => Promise<{ ok: true; rows: EngineAssemblyBomListItem[] } | { ok: false; error: string }>;
    assemblyBomPrint: (id: string) => Promise<{ ok: true; payload: EngineAssemblyBomDetails } | { ok: false; error: string }>;
    forecastBomGet: (args: {
      engineBrandId: string;
      targetEnginesPerDay?: number;
      horizonDays?: number;
      warehouseIds?: string[];
    }) => Promise<{ ok: true; rows: EngineAssemblyBomExpandedRow[]; warnings?: string[] } | { ok: false; error: string }>;
    forecastIncomingGet: (args: WarehouseForecastIncomingFilter) => Promise<{ ok: true; rows: WarehouseForecastIncomingRow[] } | { ok: false; error: string }>;
    movementsList: (args?: {
      nomenclatureId?: string;
      warehouseId?: string;
      documentHeaderId?: string;
      fromDate?: number;
      toDate?: number;
      limit?: number;
    }) => Promise<{ ok: true; rows: WarehouseMovementListItem[] } | { ok: false; error: string }>;
    nomenclaturePartSpecsList: (args?: { templateId?: string; engineBrandId?: string }) => Promise<
      | { ok: true; rows: Array<{ id: string; name: string; isActive: boolean; templateName: string | null; metadata: PartMetadata } & PartSpec> }
      | { ok: false; error: string }
    >;
    nomenclaturePartSpecGet: (args: { nomenclatureId: string }) => Promise<
      | { ok: true; spec: PartSpec | null; metadata: PartMetadata | null; name: string | null; isActive: boolean | null }
      | { ok: false; error: string }
    >;
    nomenclatureDirectoryPartCreate: (args: { name: string; code?: string | null }) => Promise<
      { ok: true; part: { id: string } } | { ok: false; error: string }
    >;
    nomenclaturePartSpecUpdate: (args: { nomenclatureId: string; spec: PartSpec; metadata?: PartMetadata }) => Promise<
      { ok: true; spec: PartSpec; metadata: PartMetadata | null } | { ok: false; error: string }
    >;
    engineInstancesList: (args?: {
      nomenclatureId?: string;
      contractId?: string;
      contractSectionNumber?: string;
      warehouseId?: string;
      status?: EngineInstanceStatus | string;
      search?: string;
      limit?: number;
      offset?: number;
    }) => Promise<{ ok: true; rows: EngineInstanceListItem[]; hasMore?: boolean } | { ok: false; error: string }>;
    engineInstanceUpsert: (args: {
      id?: string;
      nomenclatureId: string;
      serialNumber: string;
      contractId?: string | null;
      contractSectionNumber?: string | null;
      warehouseId?: string;
      currentStatus?: EngineInstanceStatus | string;
    }) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    engineInstanceDelete: (id: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
    contractSectionsGet: (contractId: string) => Promise<{ ok: true; sections: string[] } | { ok: false; error: string }>;
    // Промт КАРМАНА #877: приход по контракту из карточки контракта, обратный след по
    // договору и позиция складской номенклатуры для добавления в контракт.
    contractReceiptCreate: (args: {
      contractId: string;
      nomenclatureId: string;
      qty: number;
      docDate?: number;
      warehouseId?: string;
    }) => Promise<{ ok: true; id: string; docNo: string } | { ok: false; error: string }>;
    contractDocumentsList: (contractId: string) => Promise<
      { ok: true; rows: WarehouseContractDocumentRow[] } | { ok: false; error: string }
    >;
    contractPositionResolve: (args: { nomenclatureId?: string; partId?: string }) => Promise<
      | { ok: true; nomenclatureId: string; name: string; code: string | null; itemType: string | null }
      | { ok: false; error: string }
    >;
  };

  files: {
    // Загружает файл на сервер (сервер сам решает: локально или Яндекс.Диск).
    // `deduped`/`canOpen` приходят, когда байты совпали с уже загруженным файлом: сервер
    // отдаёт ЧУЖУЮ запись, владелец остаётся прежним, и открыть её загрузивший может не
    // всегда. Поля необязательные — старый сервер их не присылает.
    // `transferId` — идентификатор операции для полосы прогресса: задаёт инициатор
    // (renderer), чтобы он узнал свою операцию в общем списке передач.
    upload: (args: {
      path: string;
      fileName?: string;
      scope?: { ownerType: string; ownerId: string; category: string };
      transferId?: string;
    }) => Promise<
      { ok: true; file: FileRef; deduped?: true; canOpen?: boolean } | { ok: false; error: string }
    >;
    // Живой прогресс передач файлов: события main → renderer (`onProgress`) и снимок
    // текущих передач для окна, открывшегося посреди операции (`progressList`).
    onProgress: (handler: (state: FileTransferProgress | null) => void) => () => void;
    progressList: () => Promise<FileTransferProgress[]>;
    // Активная вкладка: к какой вкладке привязать полосу прогресса. Полоса видна в
    // той вкладке, из которой вызвана, и не мешает в других (владелец 10.12.2026).
    setProgressScope: (scope: string | null) => Promise<{ ok: true }>;
    // Выбор файлов в OS-диалоге (для drag&drop можно не использовать).
    // Карточка файла по id. Тем же вызовом сервер проверяет ДОСТУП: 403, если файл
    // читать нельзя. Ярлык на Верстаке прав не даёт, поэтому «взять с Верстака»
    // обязано спрашивать именно здесь, а не собирать FileRef из подписи плитки.
    meta: (args: { fileId: string }) => Promise<{ ok: true; file: FileRef } | { ok: false; error: string }>;
    // Переименовать файл: меняется имя ЗАПИСИ файла на сервере (по нему называется
    // скачанная копия). Список вложений карточки переименовывает сам — своей
    // обычной записью карточки.
    rename: (args: { fileId: string; name: string }) => Promise<{ ok: true; name: string } | { ok: false; error: string }>;
    pick: () => Promise<{ ok: true; paths: string[] } | { ok: false; error: string }>;
    // Скачивает файл в локальную папку кеша (или выбранную пользователем) и возвращает путь.
    // `transferId` — идентификатор операции для полосы прогресса.
    download: (args: { fileId: string; transferId?: string }) => Promise<{ ok: true; localPath: string } | { ok: false; error: string }>;
    // Открывает файл (скачивает при необходимости) средствами ОС.
    open: (args: { fileId: string; transferId?: string }) => Promise<{ ok: true; localPath: string } | { ok: false; error: string }>;
    // Удаляет файл на сервере (soft delete + удаление физического файла/объекта).
    delete: (args: { fileId: string }) => Promise<{ ok: true; queued?: boolean } | { ok: false; error: string }>;
    // Возвращает data: URL превью (thumbnail) либо null (если превью нет).
    previewGet: (args: { fileId: string }) => Promise<{ ok: true; dataUrl: string | null } | { ok: false; error: string }>;
    // Возвращает data: URL оригинала (полноразмерное изображение) для крупного просмотра в галерее.
    originalGet: (args: { fileId: string }) => Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }>;
    // Копирует изображение в буфер обмена Windows (одно изображение).
    copyImage: (args: { fileId: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    // Сохраняет копии выбранных файлов в выбранную пользователем папку (или на флешку).
    copyToFolder: (args: { fileIds: string[]; transferId?: string }) => Promise<{ ok: true; count: number } | { ok: false; error: string }>;
    // Собирает оригиналы во временную папку и открывает её в Проводнике (для перетаскивания в Telegram/MAX); mailto — заодно открыть черновик письма.
    revealForShare: (args: { fileIds: string[]; label?: string; mailto?: boolean }) => Promise<{ ok: true; folder: string } | { ok: false; error: string }>;
    // Собирает выбранные файлы в папку с ЧЕЛОВЕЧЕСКИМИ именами и выдаёт пути к копиям.
    // Пути выданы главным процессом — renderer не может подсунуть произвольный путь.
    // Нужны почте, чату и ИИванычу: все трое умеют работать только с путём.
    stageForShare: (args: { fileIds: string[]; label?: string }) => Promise<
      { ok: true; folder: string; files: { id: string; name: string; path: string }[] } | { ok: false; error: string }
    >;
    // Собирает выбранные фото в один PDF и сохраняет по выбранному пути (по умолчанию — Верстак).
    assemblePdf: (args: { fileIds: string[]; defaultName?: string }) => Promise<{ ok: true; savePath: string } | { ok: false; error: string }>;
    // Печатает выбранные фото (1 фото на A4) на принтер.
    print: (args: { fileIds: string[]; listHtml?: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    // Системный мастер печати фотографий для вложений карточки (промт КАРМАНА #159 + #160).
    // Серверные файлы копируются во временную папку, и уже копии уходят в мастер.
    // Дверь ждёт, пока оператор закроет мастер; `folder` — папка с копиями (её можно убрать).
    printWizard: (args: { fileIds: string[]; label?: string }) => Promise<
      { ok: true; folder: string } | { ok: false; error: string; folder?: string }
    >;
    // Регистрирует пути файлов, брошенных мышью на карточку, и возвращает их для загрузки.
    dropped: (files: File[]) => Promise<{ ok: true; paths: string[] } | { ok: false; error: string }>;
    // Достаёт из буфера обмена файлы / картинку / текст, сохраняя два последних во временный файл.
    clipboardRead: () => Promise<{ ok: true; paths: string[]; kind: 'files' | 'image' | 'text' } | { ok: false; error: string }>;
    // Текст из буфера обмена для вставки в поле карточки. В отличие от clipboardRead
    // ничего не сохраняет и путей не выдаёт — только строка.
    clipboardText: () => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
    // Спрашивает файл (.txt / .docx) и возвращает ТЕКСТ. Путь наружу не отдаётся намеренно:
    // иначе получился бы мост «прочитай любой файл с диска».
    pickText: () => Promise<{ ok: true; text: string; fileName: string } | { ok: false; error: string }>;
    // Планшет: загрузка файла содержимым (пути к файлу у WebView нет).
    uploadBlob: (args: { name: string; mime?: string; dataBase64: string; scope?: { ownerType: string; ownerId: string; category: string } }) => Promise<{ ok: true; file: FileRef } | { ok: false; error: string }>;
    // Собирает файлы ЭТОЙ карточки в `<папка загрузок>/Объекты/<имя>` и открывает её в Проводнике.
    openObjectDir: (args: { fileIds: string[]; label?: string }) => Promise<{ ok: true; folder: string } | { ok: false; error: string }>;
    // Папка скачивания/кеша.
    downloadDirGet: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
    downloadDirPick: () => Promise<{ ok: true; path: string } | { ok: false; error: string }>;
  };
  /**
   * Почта: письмо с формой программы (список или карточка).
   *
   * Своего почтового сервера у завода нет, и заводить его ради кнопки — не наша работа:
   * программа готовит письмо и файл вложения, а отправляет его почтовый клиент оператора.
   * `openDraft` открывает системный клиент через `mailto:` — вложения он не умеет, поэтому
   * файл лежит рядом (`prepareAttachment`), и оператор прикрепляет его одним движением.
   */
  mail: {
    prepareAttachment: (
      args:
        | { kind: 'list'; format: import('../domain/listExport.js').ListExportFormat; spec: import('../domain/listExport.js').ListExportSpec }
        | { kind: 'card'; spec: import('../domain/cardExport.js').CardExportSpec },
    ) => Promise<{ ok: true; path: string; name: string } | { ok: false; error: string }>;
    revealAttachment: (args: { path: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    openDraft: (args: { to?: string; cc?: string; subject: string; body: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    /**
     * «Отправить на почту» для файлов с диска оператора (промт КАРМАНА #158).
     *
     * Пути принимаются только выданные главным процессом: renderer не может
     * подсунуть произвольный путь. Программа открывает папку с файлами и почтовый
     * клиент — прикрепляет файлы оператор руками (своего сервера нет).
     */
    prepareLocalAttachment: (args: { paths: string[]; label?: string; subject?: string; body?: string }) => Promise<
      { ok: true; folder: string; note: string } | { ok: false; error: string }
    >;
  };
  exports: {
    // Список в файл Word/Excel. Файл собирает main-процесс (там живут сборщики), папку
    // выбирает оператор в «Сохранить как»; выбранная папка запоминается. `cancelled` —
    // оператор закрыл диалог: это не ошибка, ругаться на неё не надо. Что дальше делать
    // с файлом (открыть, показать в папке), main спрашивает сам — путь наружу не уходит.
    list: (args: {
      format: import('../domain/listExport.js').ListExportFormat;
      spec: import('../domain/listExport.js').ListExportSpec;
    }) => Promise<{ ok: true; path: string; name: string } | { ok: false; error: string; cancelled?: true }>;
    // Печатная форма карточки (наряд, акт, табель) в Word. Секции — те же, что уходят в печать:
    // форма описывается один раз, а не вторым сборщиком, который разъедется с листом.
    card: (
      args: import('../domain/cardExport.js').CardExportSpec,
    ) => Promise<{ ok: true; path: string; name: string } | { ok: false; error: string; cancelled?: true }>;
  };
  chat: {
    usersList: () => Promise<ChatUsersListResult>;
    list: (args: {
      mode: 'global' | 'private' | 'room';
      withUserId?: string | null;
      roomId?: string | null;
      limit?: number;
      /** Показать архивную часть переписки (старше отсечки). По умолчанию — нет. */
      includeArchived?: boolean;
    }) => Promise<ChatListResult>;
    roomsList: () => Promise<ChatRoomsListResult>;
    roomSave: (args: { id?: string | null; title: string; memberIds: string[] }) => Promise<ChatRoomSaveResult>;
    roomDelete: (args: { id: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    // Admin-only: list private dialog between any two users.
    adminListPair: (args: { userAId: string; userBId: string; limit?: number }) => Promise<ChatListResult>;
    sendText: (args: { recipientUserId?: string | null; roomId?: string | null; text: string }) => Promise<ChatSendResult>;
    sendTextEverywhere: (args: { recipientUserId?: string | null; text: string }) => Promise<ChatSendResult>;
    // Отправка файла в чат. `transferId` — идентификатор операции для полосы прогресса:
    // без него оператор не видит, что файл ещё летит.
    sendFile: (args: { recipientUserId?: string | null; path: string; transferId?: string }) => Promise<ChatSendResult>;
    sendDeepLink: (args: { recipientUserId?: string | null; link: ChatDeepLinkPayload; text?: string | null }) => Promise<ChatSendResult>;
    markRead: (args: { messageIds: string[] }) => Promise<{ ok: true; marked: number } | { ok: false; error: string }>;
    /**
     * Пометить прочитанным беседу целиком (все её сообщения от других людей).
     * Правило одно: открытая оператором беседа прочитана (промт КАРМАНА #1015).
     */
    markConversationRead: (args: {
      mode: 'global' | 'private' | 'room';
      withUserId?: string | null;
      roomId?: string | null;
    }) => Promise<{ ok: true; marked: number } | { ok: false; error: string }>;
    /**
     * Пометить прочитанным всё, что оператор видел в чате (владелец 08.12.2026).
     *
     * Пока отметка ставилась только у открытой беседы, колокольчик непрочитанных не
     * мог погаснуть: сообщения бесед и комнат, куда оператор не заходил, оставались
     * непрочитанными навсегда. Область отметки — та же, что у счётчика.
     */
    markAllRead: () => Promise<{ ok: true; marked: number } | { ok: false; error: string }>;
    /** Архив переписки беседы: сообщения старше отсечки (в ленте их нет). */
    archive: (args: {
      mode: 'global' | 'private' | 'room';
      withUserId?: string | null;
      roomId?: string | null;
      limit?: number;
    }) => Promise<ChatListResult>;
    /** Поиск по сообщениям беседы — по окну чата и по архиву. */
    search: (args: {
      mode: 'global' | 'private' | 'room';
      withUserId?: string | null;
      roomId?: string | null;
      query: string;
      limit?: number;
      includeArchived?: boolean;
    }) => Promise<{ ok: true; hits: ChatSearchHit[]; scanned: number } | { ok: false; error: string }>;
    unreadCount: () => Promise<ChatUnreadCountResult>;
    export: (args: { startMs: number; endMs: number }) => Promise<ChatExportResult>;
    deleteMessage: (args: { messageId: string }) => Promise<ChatDeleteResult>;
  };
  notes: {
    list: () => Promise<NoteListResult>;
    upsert: (args: {
      id?: string;
      title: string;
      body: NoteBlock[];
      importance: NoteImportance;
      dueAt?: number | null;
      /** Точки напоминания: несколько дат-времён на заметку (и по дням, и внутри дня). */
      reminders?: number[];
      sortOrder?: number;
    }) => Promise<NoteUpsertResult>;
    delete: (args: { noteId: string }) => Promise<NoteDeleteResult>;
    share: (args: { noteId: string; recipientUserId: string }) => Promise<NoteShareResult>;
    unshare: (args: { noteId: string; recipientUserId: string }) => Promise<NoteShareResult>;
    hide: (args: { noteId: string; hidden: boolean }) => Promise<NoteShareResult>;
    reorder: (args: { noteId: string; sortOrder: number }) => Promise<NoteShareResult>;
    usersList: () => Promise<ChatUsersListResult>;
  };
  aiChat: {
    // Асинхронный AI-чат (очередь вопросов). Считает либо этот компьютер (локальный
    // модуль MiniMax, D-243/D-244), либо сервер — если локальное звено не настроено
    // или не справилось.
    list: () => Promise<
      { ok: true; items: import('../domain/aiChatSchedule.js').AiChatRequestItem[] } | { ok: false; error: string }
    >;
    create: (args: { questionText: string; filePath?: string; section?: string | null }) => Promise<
      { ok: true; id: string } | { ok: false; error: string }
    >;
    update: (args: { id: string; questionText: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    delete: (args: { id: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    setVerdict: (args: { id: string; verdictText: string }) => Promise<{ ok: true } | { ok: false; error: string }>;
    meta: () => Promise<import('../domain/aiChatSchedule.js').AiChatMetaResult>;
    /** Кто считает вопрос: этот компьютер или сервер. */
    localStatus: () => Promise<{ ok: true; status: import('../domain/aiChatSchedule.js').AiChatLocalStatus }>;
  };
  /**
   * Действия агента (промт КАРМАНА #176, разрез 2): подготовленный список номеров
   * для окна «Добавить двигатели списком».
   */
  agentActions: {
    /** Пачка подготовленных номеров (take — забрать и забыть). */
    preparedAdd: (args?: { programId?: string | null; take?: boolean }) => Promise<{
      ok: true;
      batch: import('../domain/agentTools.js').AgentPreparedAddBatch | null;
    }>;
    /** Событие: список номеров готов (окно может открыться по нему). */
    onPreparedAdd: (
      handler: (batch: import('../domain/agentTools.js').AgentPreparedAddBatch | null) => void,
    ) => () => void;
    /**
     * Ответ оператора на запрос подтверждения действия.
     *
     * Нейросеть спрашивает оператора перед ответственным действием (сохранить, вывести,
     * скопировать) и ЖДЁТ ответа: действие выполняется только после «да».
     */
    answerConfirmation: (args: { id: string; approved: boolean }) => Promise<
      { ok: true } | { ok: false; error: string }
    >;
    /** Событие: нейросеть просит подтвердить действие. */
    onConfirmation: (handler: (request: import('../domain/agentConfirmation.js').AgentConfirmationPayload) => void) => () => void;
    /** Запросы, на которые оператор ещё не ответил (окно после перезагрузки). */
    pendingConfirmation: () => Promise<{
      ok: true;
      requests: import('../domain/agentConfirmation.js').AgentConfirmationPayload[];
    }>;
    /** Событие: агент сделал шаг (или его отменили). */
    onStep: (handler: (step: import('../domain/agentConfirmation.js').AgentStepPayload) => void) => () => void;
  };
  /** Часы компьютера против часов сервера + перезапуск программы. */
  system: {
    clockStatus: () => Promise<
      | {
          ok: true;
          skewMs: number | null;
          checkedAt: number | null;
          serverTimeMs: number | null;
          rttMs: number | null;
          error: string | null;
        }
      | { ok: false; error: string }
    >;
    clockCheck: () => Promise<
      | {
          ok: true;
          skewMs: number | null;
          checkedAt: number | null;
          serverTimeMs: number | null;
          rttMs: number | null;
          error: string | null;
        }
      | { ok: false; error: string }
    >;
    /** Пробуем синхронизировать часы службой времени Windows. */
    clockSync: () => Promise<
      | {
          ok: true;
          skewMs: number | null;
          checkedAt: number | null;
          serverTimeMs: number | null;
          rttMs: number | null;
          error: string | null;
        }
      | { ok: false; error: string }
    >;
    /** Открыть настройки даты и времени Windows (без прав администратора). */
    openDateTimeSettings: () => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Перезапуск программы: штатное гашение и подъём заново. */
    restart: () => Promise<{ ok: true } | { ok: false; error: string }>;
  };
  aiAgent: {
    // Синхронный AI-контур снесён 2026-07-25; остался только event-лог.
    logEvent: (args: AiAgentLogRequest) => Promise<AiAgentLogResponse>;
  };
};
