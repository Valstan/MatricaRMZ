// Карта функций программы: что в ней есть, как называется в исходниках и как связано.
//
// КАНОН — файл `docs/feature-map/modules.json` (его собирает отдельная нитка и он же
// проверяется сверкой с кодом). Здесь только правила работы с этими данными: разбор,
// приоритет названий, поиск. Интерфейс ничего не придумывает — он показывает то, что
// в файле, и поверх каноничного названия — пользовательское переопределение владельца.
//
// ПРАВИЛО ПРИОРИТЕТА (одно на всю программу):
//   показываемое название = пользовательское переопределение ?? канонический `title`.
// Переопределение живёт ОТДЕЛЬНО от канона (см. `featureMap.ownerRenames` в настройках
// клиента): сверка карты с кодом от правки названия не ломается — расходится только
// подпись на экране.

/** Тип узла карты. */
export type FeatureMapNodeKind = 'screen' | 'module' | 'list' | 'action' | 'entity';

/** Как узел называется в исходниках. */
export type FeatureMapNodeCode = {
  route?: string;
  component?: string;
  path?: string;
};

/** Запись карты — одна строка файла `modules.json`. */
export type FeatureMapNode = {
  id: string;
  title: string;
  aliases?: string[];
  kind: FeatureMapNodeKind;
  code?: FeatureMapNodeCode;
  summary?: string;
  links?: string[];
  /** Может ли владелец переименовать узел. Явно `false` — нельзя. */
  ownerRenameable?: boolean;
};

/** Узел на экране: канон + то, что показываем. */
export type FeatureMapViewNode = FeatureMapNode & {
  /** Что показываем на экране (переопределение или канон). */
  displayTitle: string;
  /** Название изменено владельцем. */
  renamed: boolean;
  /** Каноническое название (то, что в файле). */
  canonicalTitle: string;
  /** Разрешена ли правка названия. */
  renameable: boolean;
  /** Псевдонимы — прежние и разные варианты названия. */
  aliases: string[];
  /** Связанные узлы (id). */
  links: string[];
};

/** Карта целиком — то, что приходит с диска. */
export type FeatureMapData = {
  nodes: FeatureMapNode[];
  /** Откуда прочитали (путь к файлу) — для подписи на экране. */
  source: string | null;
  /** Почему карты нет (файла нет / файл не разобран). Пусто — данные есть. */
  emptyReason: string | null;
};

export const FEATURE_MAP_NODE_KINDS: readonly FeatureMapNodeKind[] = ['screen', 'module', 'list', 'action', 'entity'];

/** Подписи видов узлов — по-русски, как их зовёт владелец. */
export const FEATURE_MAP_KIND_LABELS: Record<FeatureMapNodeKind, string> = {
  screen: 'Экраны',
  module: 'Модули',
  list: 'Списки',
  action: 'Действия',
  entity: 'Сущности',
};

/** Порядок видов на экране: от крупного к мелкому. */
export const FEATURE_MAP_KIND_ORDER: readonly FeatureMapNodeKind[] = ['screen', 'module', 'list', 'action', 'entity'];

export function isFeatureMapNodeKind(value: unknown): value is FeatureMapNodeKind {
  return typeof value === 'string' && (FEATURE_MAP_NODE_KINDS as readonly string[]).includes(value);
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = str(item).trim();
    if (text) out.push(text);
  }
  return out;
}

/**
 * Разбор одной записи файла карты. Некорректную запись пропускаем — карта не должна
 * ронять экран из-за одной битой строки.
 */
export function parseFeatureMapNode(raw: unknown): FeatureMapNode | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = str(obj.id).trim();
  if (!id) return null;
  const kind = isFeatureMapNodeKind(obj.kind) ? obj.kind : 'module';
  const codeRaw = (obj.code ?? {}) as Record<string, unknown>;
  const code: FeatureMapNodeCode = {
    ...(str(codeRaw.route).trim() ? { route: str(codeRaw.route).trim() } : {}),
    ...(str(codeRaw.component).trim() ? { component: str(codeRaw.component).trim() } : {}),
    ...(str(codeRaw.path).trim() ? { path: str(codeRaw.path).trim() } : {}),
  };
  return {
    id,
    title: str(obj.title).trim() || id,
    aliases: strList(obj.aliases),
    kind,
    ...(Object.keys(code).length ? { code } : {}),
    ...(str(obj.summary).trim() ? { summary: str(obj.summary).trim() } : {}),
    links: strList(obj.links),
    ownerRenameable: obj.ownerRenameable !== false,
  };
}

/**
 * Разбор файла карты целиком. Файл — это массив записей; пустой массив, мусор и
 * отсутствие файла — не ошибка, а пустое состояние с текстом.
 */
export function parseFeatureMapNodes(raw: unknown): FeatureMapNode[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: FeatureMapNode[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const node = parseFeatureMapNode(item);
    if (!node || seen.has(node.id)) continue;
    seen.add(node.id);
    out.push(node);
  }
  return out;
}

/** Переопределения названий: id узла → название владельца. */
export type FeatureMapOwnerRenames = Record<string, string>;

/**
 * Слияние канона с правками владельца. Приоритет один: переопределение показывается
 * вместо канона, но канон сохраняется и виден рядом (иначе сверка карты с кодом
 * становится невозможной — правка не должна стирать исходное название).
 */
export function applyFeatureMapOwnerRenames(
  nodes: readonly FeatureMapNode[],
  renames: FeatureMapOwnerRenames | null | undefined,
): FeatureMapViewNode[] {
  const map = renames ?? {};
  return nodes.map((node) => {
    const owner = str(map[node.id]).trim();
    const renamed = owner.length > 0;
    return {
      ...node,
      canonicalTitle: node.title,
      displayTitle: renamed ? owner : node.title,
      renamed,
      renameable: node.ownerRenameable !== false,
      aliases: node.aliases ?? [],
      links: node.links ?? [],
    };
  });
}

/** Нормализация для поиска: регистр, «ё», лишние пробелы. */
export function normalizeFeatureMapText(value: string): string {
  return str(value)
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Все слова, по которым ищется узел: название, псевдонимы, имя в коде, путь. */
export function featureMapSearchHaystack(node: FeatureMapNode | FeatureMapViewNode): string {
  const parts = [
    node.title,
    ...(node.aliases ?? []),
    node.id,
    node.code?.route,
    node.code?.component,
    node.code?.path,
  ];
  return normalizeFeatureMapText(parts.filter(Boolean).join(' '));
}

/**
 * Поиск по карте: по названию и по псевдонимам (прежние и разные варианты названия
 * тоже находятся) — иначе владелец не найдёт раздел по старому слову.
 *
 * ВСЕ слова запроса должны найтись — иначе «реестр двигателей» выдала бы всё, где
 * есть слово «двигателей», и нужный раздел тонул бы в лишнем.
 */
export function searchFeatureMapNodes<T extends FeatureMapNode | FeatureMapViewNode>(
  nodes: readonly T[],
  query: string,
): T[] {
  const needle = normalizeFeatureMapText(query);
  if (!needle) return [...nodes];
  const words = needle.split(' ').filter(Boolean);
  return nodes.filter((node) => {
    const haystack = featureMapSearchHaystack(node);
    return words.every((word) => haystack.includes(word));
  });
}

/** Узлы по id — чтобы Related-ссылки вели в то же дерево. */
export function featureMapNodesById(nodes: readonly FeatureMapViewNode[]): Map<string, FeatureMapViewNode> {
  return new Map(nodes.map((node) => [node.id, node]));
}

/**
 * Связи узла в обе стороны: куда он сам ссылается и кто ссылается на него.
 * Обратные связи нужны, чтобы видеть, кто пользуется разделом (владелец ищет, где
 * разрыв: кто его зовёт).
 */
export function featureMapRelatedNodes(
  node: FeatureMapViewNode,
  nodes: readonly FeatureMapViewNode[],
): { outgoing: FeatureMapViewNode[]; incoming: FeatureMapViewNode[] } {
  const outgoingIds = new Set(node.links ?? []);
  const outgoing = nodes.filter((n) => outgoingIds.has(n.id));
  const incoming = nodes.filter((n) => (n.links ?? []).includes(node.id));
  return { outgoing, incoming };
}
