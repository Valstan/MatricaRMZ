/**
 * Ступенчатый фильтр списка — движок, общий для двигателей и контрактов.
 *
 * Первая ступень — по каким полям вообще фильтруем, вторая — какие значения этих полей
 * оставить. Пустой набор значений означает «все»: так у оператора нет состояния «выбрал поле
 * и ничего не видно».
 *
 * **Отсечение считается в обе стороны, а не по порядку выбора.** Варианты каждого поля берутся
 * из строк, прошедших ВСЕ ОСТАЛЬНЫЕ ступени, — тогда выбор заказчика сужает список марок, а
 * выбор марки сужает список заказчиков, и порядок, в котором оператор щёлкал, ни на что не влияет.
 * Жёсткая лесенка «сперва заказчик, потом контракт» этого не даёт: начав снизу, оператор упирается
 * в пустой список и не понимает, чем именно он себя загнал в угол.
 *
 * Ступень бывает двух видов: список значений и диапазон дат. Второй вид нужен потому, что дата не
 * складывается в перечислимый список — вариантов столько же, сколько строк, и выбирать из них
 * нечего. Оба вида отбирают вместе и на равных.
 */

export type FacetValue = {
  /** Значение, по которому строка попадает в отбор (главное; оно же подпись ступени). */
  value: string;
  label: string;
  /**
   * Другие значения этой же строки: строки подходит по ЛЮБОМУ из них (движок берёт все,
   * не только главное). Нужно ступеням вида «есть ли такой этап», где у строки множество
   * значений, а главное из них — первое по порядку линейки, иначе выбор «Сборка» отбирал
   * бы только тех, у кого сборка — последний этап.
   */
  values?: readonly string[];
  /**
   * Подписи для значений из `values` (главное значение подписано в `label`). Нужны ступеням,
   * где у строки несколько значений с разными подписями: например, двигатель на ДС значится
   * и как «договор», и как «договор — ДС 2», и в списке вариантов оба должны читаться.
   */
  extraLabels?: Readonly<Record<string, string>>;
  /**
   * Значения «СЕЙЧАС»: строка СЕЙЧАС на этом значении (например, двигатель стоит на
   * этапе `stageNow:obkatka`).
   *
   * Это ОТДЕЛЬНОЕ пространство имён, а не ещё одна строка в `values`: «проходил этап
   * когда-то» и «стоит на этапе сейчас» — разные вопросы об одном этапе. Живут они в
   * ОДНОЙ ступени (промт КАРМАНА #277), и различие видно по пометке «сейчас» рядом с
   * этапом и остаётся выбираемым — отдельным значением той же ступени.
   */
  nowValues?: readonly string[];
};

/** Диапазон дат ступени: границы включительно, одна дата = «ровно этот день». */
export type FacetDateRange = { from?: string; to?: string };

export type FacetDescriptor<Row> =
  | {
      kind: 'values';
      id: string;
      /** Подпись ступени — как колонка в списке, чтобы оператор узнал поле в лицо. */
      label: string;
      /** Значение поля у строки; `null` — у этой строки поля нет (в отбор по нему не попадёт). */
      valueOf: (row: Row) => FacetValue | null;
      /**
       * Полный ряд значений ступени, когда он известен заранее (справочник этапов, статусы):
       * показывается весь и в этом порядке, пустые — нулём. Без него ступень предлагает только
       * то, что встретилось в строках, и этап без двигателей исчезает из фильтра (владелец 16.09:
       * «обкатки нет в фильтре» — ни один двигатель в ней сейчас не стоял).
       */
      options?: readonly FacetValue[];
      /**
       * «Сейчас»-вариант значения: какое значение той же ступени означает «строка СЕЙЧАС
       * на этом этапе» (для этапа ремонта — `stage:<код>` → `stageNow:<код>`).
       *
       * Нужен там, где в одной ступени живут два разных вопроса об одном поле: «проходил
       * когда-то» и «сейчас». Список значений при этом остаётся ОДНИМ — этап не
       * выводится вторым списком с другими цифрами (промт КАРМАНА #277).
       */
      nowValueOf?: (value: string) => string | null;
      /**
       * Заметка к значению ступени — считается по строкам, прошедшим ОСТАЛЬНЫЕ ступени
       * (например «повторов 3» у этапа, который проходили повторно).
       */
      noteOf?: (rows: readonly Row[], value: string) => string | null;
      /**
       * Ступень уходит под спойлер: в основном ряду кнопок её нет, она открывается
       * отдельной кнопкой внутри уже раскрытой панели (промт КАРМАНА #277).
       */
      secondary?: boolean;
      /**
       * Признак режима ступени — короткая метка рядом с её названием на кнопке
       * («Этапы и место · сейчас»).
       *
       * ЗАЧЕМ. Панель фильтров сворачивается за кнопку «Фильтры», а список при этом
       * укорочен: без признака на самой кнопке ступени оператор не видит, почему строк
       * меньше (владелец 05.12.2026). Поясняющая надпись под рядом кнопок запрещена
       * решением владельца от 18.11.2026 — остаётся метка на кнопке.
       */
      modeBadge?: string;
    }
  | {
      kind: 'dateRange';
      id: string;
      label: string;
      /** Дата строки в мс; `null` — даты нет (в отбор по диапазону не попадёт). */
      dateOf: (row: Row) => number | null;
      /**
       * Все даты строки, когда их несколько (двигатель проходил этапы в разные дни): строка
       * подходит, если ЛЮБАЯ попала в диапазон. Без него отбор идёт по одной `dateOf`
       * (владелец 19.10.2026: «двигатель попадает в день D, если любой его этап был в D»).
       */
      datesOf?: (row: Row) => readonly (number | null | undefined)[];
      /** Ступень уходит под спойлер (см. `secondary` у ступени-значений). */
      secondary?: boolean;
      /** Признак режима ступени на её кнопке (см. `modeBadge` у ступени-значений). */
      modeBadge?: string;
    };

/**
 * Выбор по ступеням: список значений либо диапазон дат — по виду ступени.
 * Поля нет в объекте, список пуст или у диапазона нет ни одной границы — ступень не отбирает.
 */
export type FacetSelection = Record<string, string[] | FacetDateRange | undefined>;

export type FacetOption = FacetValue & {
  count: number;
  selected: boolean;
  /**
   * «Сейчас»-вариант значения: сколько строк СЕЙЧАС на этом значении и выбрано ли оно.
   * Значение отдельное (`stageNow:<код>`), но ряд остаётся один — этап не задваивается.
   */
  now?: { value: string; count: number; selected: boolean };
  /** Заметка рядом со счётчиком («повторов 3»). */
  note?: string;
};

function text(value: unknown): string {
  return String(value ?? '').trim();
}

/**
 * Граница диапазона из `YYYY-MM-DD`. `to` берётся концом суток: оператор, выбравший
 * «по 5 сентября», ждёт, что строка от 5-го числа днём останется в списке.
 */
export function facetDateBound(value: string | undefined, edge: 'from' | 'to'): number | null {
  const day = text(value);
  if (!day) return null;
  const start = Date.parse(`${day}T00:00:00`);
  if (!Number.isFinite(start)) return null;
  return edge === 'from' ? start : start + 24 * 60 * 60 * 1000 - 1;
}

function selectedOf(selection: FacetSelection, id: string): string[] {
  const raw = selection[id];
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
}

/** Диапазон ступени; `null` — ступень по датам ничего не ограничивает. */
export function facetRangeOf(selection: FacetSelection, id: string): FacetDateRange | null {
  const raw = selection[id];
  if (raw == null || Array.isArray(raw) || typeof raw !== 'object') return null;
  const from = text((raw as FacetDateRange).from);
  const to = text((raw as FacetDateRange).to);
  if (!from && !to) return null;
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

function isActive<Row>(selection: FacetSelection, facet: FacetDescriptor<Row>): boolean {
  return facet.kind === 'dateRange' ? facetRangeOf(selection, facet.id) != null : selectedOf(selection, facet.id).length > 0;
}

/** Отбирает ли ступень с этим id — снаружи вид ступени знать не нужно. */
export function facetIsActive<Row>(
  facets: readonly FacetDescriptor<Row>[],
  selection: FacetSelection,
  id: string,
): boolean {
  const facet = facets.find((f) => f.id === id);
  return facet != null && isActive(selection, facet);
}

/** Проходит ли строка ступень. Неактивная ступень — проходит всё. */
function passes<Row>(row: Row, facet: FacetDescriptor<Row>, selection: FacetSelection): boolean {
  if (facet.kind === 'dateRange') {
    const range = facetRangeOf(selection, facet.id);
    if (range == null) return true;
    const dates = facet.datesOf ? facet.datesOf(row) : [facet.dateOf(row)];
    const known = dates.filter((ms): ms is number => typeof ms === 'number' && Number.isFinite(ms) && ms > 0);
    if (known.length === 0) return false;
    const from = facetDateBound(range.from, 'from');
    const to = facetDateBound(range.to, 'to');
    return known.some((ms) => (from == null || ms >= from) && (to == null || ms <= to));
  }
  const selected = selectedOf(selection, facet.id);
  if (selected.length === 0) return true;
  const v = facet.valueOf(row);
  if (v == null) return false;
  if (selected.includes(v.value)) return true;
  // Строка с несколькими значениями (например, «есть этап»): подходит по любому из них.
  if ((v.values ?? []).some((x) => selected.includes(x))) return true;
  // «Сейчас»-значения — тот же вопрос об одном поле, но отдельное пространство имён:
  // выбрали «сейчас на обкатке» — подходит тот, кто стоит на обкатке СЕЙЧАС.
  return (v.nowValues ?? []).some((x) => selected.includes(x));
}

/** Отобрать строки по всем ступеням сразу. */
export function applyFacets<Row>(
  facets: readonly FacetDescriptor<Row>[],
  rows: readonly Row[],
  selection: FacetSelection,
): Row[] {
  const active = facets.filter((f) => isActive(selection, f));
  if (active.length === 0) return [...rows];
  return rows.filter((row) => active.every((facet) => passes(row, facet, selection)));
}

/**
 * Варианты одной ступени с числом строк — по строкам, прошедшим ВСЕ ОСТАЛЬНЫЕ ступени.
 * Своя ступень из отбора исключена намеренно: иначе выбор одного значения схлопнул бы список
 * вариантов до него самого, и снять выбор было бы не с чего.
 */
export function facetOptions<Row>(
  facets: readonly FacetDescriptor<Row>[],
  rows: readonly Row[],
  selection: FacetSelection,
  facetId: string,
): FacetOption[] {
  const facet = facets.find((f) => f.id === facetId);
  // У ступени по датам вариантов нет — её «значения» это две границы, а не список.
  if (!facet || facet.kind !== 'values') return [];
  const others = facets.filter((f) => f.id !== facetId && isActive(selection, f));

  const counts = new Map<string, { label: string; count: number }>();
  const labelByValue = new Map((facet.options ?? []).map((o) => [o.value, o.label]));
  // Строки, прошедшие ОСТАЛЬНЫЕ ступени: по ним считаются и заметки («повторов 3»).
  const passingRows: Row[] = [];
  // Счётчики «СЕЙЧАС» по «сейчас»-значениям (`stageNow:<код>`): сколько строк стоит на
  // этом этапе СЕЙЧАС. Считаются отдельно от «проходил», но в том же ряду значений.
  const nowCounts = new Map<string, number>();
  const nowValueSet = new Set<string>();
  for (const row of rows) {
    if (!others.every((f) => passes(row, f, selection))) continue;
    passingRows.push(row);
    const v = facet.valueOf(row);
    if (!v) continue;
    // Строка с несколькими значениями засчитывается под каждым из них: счётчик отвечает
    // на вопрос «сколько двигателей имеют этап X», а не «сколько строк в списке».
    // Один и тот же ключ дважды не считаем: главное значение строки часто входит и в
    // список её значений (ступень «История»), и без этого счётчик первого этапа
    // двигателя был бы вдвое больше настоящего.
    for (const key of new Set([v.value, ...(v.values ?? [])])) {
      const cur = counts.get(key);
      if (cur) cur.count += 1;
      else
        counts.set(key, {
          label: key === v.value ? v.label : (labelByValue.get(key) ?? v.extraLabels?.[key] ?? key),
          count: 1,
        });
    }
    // «Сейчас»-значения в счётчик «проходил» не идут: это другой вопрос об одном этапе.
    for (const nv of v.nowValues ?? []) {
      nowValueSet.add(nv);
      nowCounts.set(nv, (nowCounts.get(nv) ?? 0) + 1);
    }
  }

  const selected = new Set(selectedOf(selection, facetId));
  // Ступень с известным рядом значений: сперва весь ряд в его порядке (пустые — нулём), потом
  // то, что встретилось в строках сверх ряда (архивный вид работ у старого этапа).
  const seeded = facet.options ?? [];
  const seededValues = new Set(seeded.map((o) => o.value));
  // «Сейчас»-значения НИКОГДА не становятся отдельной строкой ряда: этап должен быть
  // в списке один (промт КАРМАНА #277) — с пометкой «сейчас» и своим счётчиком.
  for (const o of seeded) {
    const nv = facet.nowValueOf?.(o.value);
    if (nv) nowValueSet.add(nv);
  }
  /** Собрать вариант ступени: счётчик, «сейчас»-вариант и заметка. */
  const build = (value: string, label: string, count: number, isSelected: boolean): FacetOption => {
    const nowValue = facet.nowValueOf?.(value) ?? null;
    const now = nowValue
      ? { value: nowValue, count: nowCounts.get(nowValue) ?? 0, selected: selected.has(nowValue) }
      : undefined;
    const note = facet.noteOf?.(passingRows, value) ?? undefined;
    return {
      value,
      label,
      count,
      selected: isSelected,
      ...(now ? { now } : {}),
      ...(note ? { note } : {}),
    };
  };
  const out: FacetOption[] = seeded.map((o) => build(o.value, o.label, counts.get(o.value)?.count ?? 0, selected.has(o.value)));
  const extra: FacetOption[] = [];
  for (const [value, x] of counts) {
    if (seededValues.has(value)) continue;
    if (nowValueSet.has(value)) continue;
    extra.push(build(value, x.label, x.count, selected.has(value)));
  }
  // Уже выбранное значение, которого не осталось в отборе, всё равно показываем нулём: иначе
  // снять его можно было бы только сбросом всего фильтра.
  for (const value of selected) {
    if (counts.has(value) || seededValues.has(value)) continue;
    if (nowValueSet.has(value)) continue;
    extra.push(build(value, value, 0, true));
  }
  extra.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'ru'));
  return [...out, ...extra];
}

/** Переключить одно значение ступени. */
export function toggleFacetValue(selection: FacetSelection, facetId: string, value: string): FacetSelection {
  const current = selectedOf(selection, facetId);
  const next = current.includes(value) ? current.filter((x) => x !== value) : [...current, value];
  const out: FacetSelection = { ...selection };
  if (next.length === 0) delete out[facetId];
  else out[facetId] = next;
  return out;
}

/** Убрать ступень целиком (и её выбор). */
export function clearFacet(selection: FacetSelection, facetId: string): FacetSelection {
  if (selection[facetId] == null) return selection;
  const out: FacetSelection = { ...selection };
  delete out[facetId];
  return out;
}

/** Задать границу диапазона дат; обе пустые — ступень уходит из выбора. */
export function setFacetDateBound(
  selection: FacetSelection,
  facetId: string,
  edge: 'from' | 'to',
  value: string,
): FacetSelection {
  const current = facetRangeOf(selection, facetId) ?? {};
  const next: FacetDateRange = { ...current, [edge]: text(value) };
  const from = text(next.from);
  const to = text(next.to);
  const out: FacetSelection = { ...selection };
  if (!from && !to) delete out[facetId];
  else out[facetId] = { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  return out;
}

/**
 * Ровно один день: обе границы разом (владелец 19.10.2026 — быстрый выбор одного дня поверх
 * диапазона). Пусто — ступень уходит из выбора. Вид записи тот же `{from, to}`, своего
 * поля у диапазона нет: иначе список пришлось бы учить второму способу отбора по датам.
 */
export function setFacetDay(selection: FacetSelection, facetId: string, day: string): FacetSelection {
  const value = text(day);
  const out: FacetSelection = { ...selection };
  if (!value) delete out[facetId];
  else out[facetId] = { from: value, to: value };
  return out;
}

/** Сколько ступеней реально отбирает — для подписи кнопки. */
export function activeFacetCount<Row>(facets: readonly FacetDescriptor<Row>[], selection: FacetSelection): number {
  return facets.reduce((sum, f) => sum + (isActive(selection, f) ? 1 : 0), 0);
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Потолок значения ступени. Равен потолку текстового поля этапа работ (`WORK_SHEET_MAX_TEXT`):
 * пока он был меньше, длинное значение резалось при сохранении выбора, переставало совпадать
 * с самим значением строки, и ступень молча переставала отбирать — выбор есть, отбора нет.
 * Потолок оставлен: состояние списка роумится, и в него может приехать что угодно.
 */
const FACET_VALUE_MAX = 500;

/** Санитайзер: состояние списка роумится, и в него может приехать что угодно. */
export function sanitizeFacetSelection<Row>(facets: readonly FacetDescriptor<Row>[], raw: unknown): FacetSelection {
  if (typeof raw !== 'object' || raw == null || Array.isArray(raw)) return {};
  const out: FacetSelection = {};
  for (const facet of facets) {
    const value = (raw as Record<string, unknown>)[facet.id];
    if (facet.kind === 'dateRange') {
      if (typeof value !== 'object' || value == null || Array.isArray(value)) continue;
      const from = text((value as FacetDateRange).from);
      const to = text((value as FacetDateRange).to);
      const range: FacetDateRange = {
        ...(DAY_RE.test(from) ? { from } : {}),
        ...(DAY_RE.test(to) ? { to } : {}),
      };
      if (range.from || range.to) out[facet.id] = range;
      continue;
    }
    if (!Array.isArray(value)) continue;
    const values = value.map((x) => String(x ?? '').trim().slice(0, FACET_VALUE_MAX)).filter(Boolean).slice(0, 200);
    if (values.length > 0) out[facet.id] = Array.from(new Set(values));
  }
  return out;
}
