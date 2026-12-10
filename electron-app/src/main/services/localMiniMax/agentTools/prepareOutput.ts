// ПОДГОТОВИТЬ ДАННЫЕ ДЛЯ ВЫВОДА — общий инструмент («в любом разделе»).
//
// ЗАЧЕМ. Владелец (09.12.2026): нейросеть «подготавливает данные для ввода или вывода».
// Про «ввод» уже есть инструмент ПП (готовит номера и открывает окно «Добавить списком»),
// а вот «вывод» — подготовка данных, которые оператор выведет сам (скопирует, выгрузит,
// напечатает) — делал некому.
//
// ЧТО ДЕЛАЕТ. Ничего не пишет и ничего не выводит: готовит набор данных и ПОКАЗЫВАЕТ его
// оператору панелью в окне. Запись, печать и выгрузка — за оператором, как и сейчас.
//
// ПОЧЕМУ ОБЩИЙ. Подготовить выгрузку уместно в любом разделе, а гейт берёт раздел, из
// которого оператор пришёл: право и правило раздела те же, что у любого действия.
// Универсальность помечена `section: '*'` — иначе инструмент пришлось бы заводить
// в каждом разделе (а это вторая копия правила, ADR-0011).

import { randomUUID } from 'node:crypto';

import { PermissionCode } from '@matricarmz/shared';

import type { AgentToolDefinition, AgentToolResult } from './types.js';

/** Подготовленный набор данных для вывода. */
export type AgentPreparedOutput = {
  id: string;
  /** Заголовок набора (что это за данные). */
  title: string;
  /** Текст — как оператор его увидит и сможет скопировать. */
  text: string;
  /** Сколько строк в наборе (для итога оператору). */
  rows: number;
  createdAt: number;
};

/** Куда класть подготовленный набор (в окне его заберёт renderer). */
let lastPreparedOutput: AgentPreparedOutput | null = null;

/** Последний подготовленный набор (окно забирает при открытии). */
export function takePreparedOutput(): AgentPreparedOutput | null {
  const value = lastPreparedOutput;
  lastPreparedOutput = null;
  return value;
}

/** Код действия в журнале: `agent.<домен>.<операция>`. */
export const AGENT_ACTION_PREPARE_OUTPUT = 'agent.module.prepare_output';

/**
 * Подготовить данные для вывода.
 *
 * Вход: `title` (что это за данные) и либо `text` (готовая строка), либо `rows`
 * (массив строк — таблица). Одно из двух обязательно.
 */
export const prepareOutput: AgentToolDefinition = {
  id: 'module.prepareOutput',
  titleRu: 'Подготовить данные для вывода',
  // Право — «пользоваться чатом»: действие выполняет нейросеть от имени оператора,
  // и без права на чат оператор не может её позвать. Своих прав у агента нет.
  requires: [PermissionCode.ChatUse],
  section: '*',
  level: 'viewer',
  descriptionRu:
    'Готовит набор данных для ВЫВОДА и показывает его оператору панелью в окне. ' +
    'Ничего не записывает и не выводит сама: выгрузку, печать и копирование делает оператор. ' +
    'Вход: title — что это за данные; text — готовая строка (или rows — массив строк таблицы). ' +
    'Отказ — это отказ, а не «сделано».',
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Заголовок набора данных — что это за данные (например, «Номера двигателей к добавлению»).',
      },
      text: {
        type: 'string',
        description: 'Готовая строка с данными — её оператор увидит и сможет скопировать.',
      },
      rows: {
        type: 'array',
        description: 'Строки таблицей — каждая строка это массив значений ячеек.',
        items: { type: 'array', items: { type: 'string' } },
      },
    },
    additionalProperties: false,
  },
  handler: async (_ctx, args): Promise<AgentToolResult> => {
    const title = String(args.title ?? '').trim() || 'Данные для вывода';
    const rows = Array.isArray(args.rows) ? (args.rows as unknown[][]) : [];
    const text = String(args.text ?? '').trim() || rows.map((row) => (Array.isArray(row) ? row.join('\t') : String(row))).join('\n');
    if (!text) return { ok: false, error: 'нечего готовить: нет ни текста, ни строк' };
    const prepared: AgentPreparedOutput = {
      id: `out_${randomUUID()}`,
      title,
      text,
      rows: rows.length || text.split('\n').filter((line) => line.trim()).length,
      createdAt: Date.now(),
    };
    lastPreparedOutput = prepared;
    return {
      ok: true,
      summary: `Подготовлено данных для вывода: «${title}» (${prepared.rows} строк). Показал оператору панелью — выгрузку и печать делает оператор.`,
      data: { title: prepared.title, rows: prepared.rows },
    };
  },
};
