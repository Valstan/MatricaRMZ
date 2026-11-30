const RU_LOCALE = 'ru-RU';
const MOSCOW_TIME_ZONE = 'Europe/Moscow';

function toDate(value: number | Date) {
  return value instanceof Date ? value : new Date(value);
}

function toFiniteNumber(value: number) {
  return Number.isFinite(value) ? value : 0;
}

export function formatMoscowDate(value: number | Date) {
  return toDate(value).toLocaleDateString(RU_LOCALE, { timeZone: MOSCOW_TIME_ZONE });
}

export function formatMoscowDateTime(value: number | Date) {
  return toDate(value).toLocaleString(RU_LOCALE, { timeZone: MOSCOW_TIME_ZONE });
}

// Дата+время без секунд для ячеек списков: «01.06.2026, 10:32». Секунды в списках —
// шум, который раздувал значение до ~20 символов и обрезался узкой колонкой
// («…10:3…»). UI-аудит проход-2 #2.
export function formatListDateTime(value: number | Date) {
  return toDate(value).toLocaleString(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatMoscowTime(value: number | Date) {
  return toDate(value).toLocaleTimeString(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatMoscowLongDateTime(value: number | Date) {
  const date = toDate(value);
  const datePart = new Intl.DateTimeFormat(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
  const timePart = new Intl.DateTimeFormat(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return `${datePart.replace(/\s*г\.?$/u, '')}, ${timePart}`;
}

// «14 июля» — день + месяц словом, без года (печатные формы: год виден в дате наряда).
export function formatMoscowDayMonthName(value: number | Date) {
  return new Intl.DateTimeFormat(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    day: 'numeric',
    month: 'long',
  }).format(toDate(value));
}

export function formatRuNumber(value: number, options: Intl.NumberFormatOptions = {}) {
  return toFiniteNumber(value).toLocaleString(RU_LOCALE, options);
}

export function formatRuMoney(value: number, options: Intl.NumberFormatOptions = {}) {
  return `${formatRuNumber(value, options)} ₽`;
}

export function formatRuPercent(value: number, options: Intl.NumberFormatOptions = { minimumFractionDigits: 1, maximumFractionDigits: 1 }) {
  return `${formatRuNumber(value, options)}%`;
}

// Ключ московских суток «YYYY-MM-DD» — по нему чат режет ленту на дни. Считать
// день по локальной дате клиента нельзя: у машин в разных поясах разделители
// встали бы в разных местах одной и той же переписки.
export function moscowDayKey(value: number | Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MOSCOW_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(toDate(value));
  return parts;
}

// «ГГГГ-ММ-ДД» из поля ввода даты → мс. Полдень, а не полночь: клиент может стоять
// в другом часовом поясе, и дата не должна уехать на сутки назад.
export function parseIsoDateToMs(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  const ts = new Date(Number(y), Number(mo) - 1, Number(d), 12, 0, 0, 0).getTime();
  return Number.isFinite(ts) ? ts : null;
}

// Значение поля ввода даты («ГГГГ-ММ-ДД») → метка времени. ПОЛНОЧЬ по местному
// времени — так пишут даты в атрибуты карточек; разница с `parseIsoDateToMs` (полдень)
// осознанная.
//
// Раньше эта пара была написана в карточках слоя интерфейса двадцать с лишним раз:
// правка разбора даты доезжала только до той карточки, где её поправили. Варианты с
// ДРУГИМ смыслом (разбор по полдню в диалогах смены, нулевая метка как видимая дата)
// остались локальными — список и цена решения — в
// `docs/pending/dubl-obshchih-modulev-lestnicy-i-escapehtml.md`.
export function fromInputDateValue(value: string): number | null {
  if (!value) return null;
  const [y, m, d] = value.split('-').map((x) => Number(x));
  if (!y || !m || !d) return null;
  const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : null;
}

// Метка времени → значение поля ввода даты («ГГГГ-ММ-ДД»).
// Пустое и нечисловое значение → пустая строка (значение даты не показываем).
export function toInputDateValue(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

// Подпись разделителя дня в ленте чата: «Сегодня» / «Вчера» / «15 августа 2026».
export function formatChatDaySeparator(value: number | Date, now: number | Date = Date.now()): string {
  const dayKey = moscowDayKey(value);
  const todayKey = moscowDayKey(now);
  if (dayKey === todayKey) return 'Сегодня';
  const yesterdayKey = moscowDayKey(toDate(now).getTime() - 24 * 60 * 60 * 1000);
  if (dayKey === yesterdayKey) return 'Вчера';
  return new Intl.DateTimeFormat(RU_LOCALE, {
    timeZone: MOSCOW_TIME_ZONE,
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
    .format(toDate(value))
    .replace(/\s*г\.?$/u, '');
}
