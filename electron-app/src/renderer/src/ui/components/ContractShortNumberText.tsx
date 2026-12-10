import React from 'react';

import { shortContractDigits } from '@matricarmz/shared';

/**
 * Ячейка колонки «сокращённый номер контракта» (владелец 09.12.2026):
 * «показывать в колонке именно эти три цифры, а при наведении мышки на него показывать
 * целиком весь номер контракта».
 *
 * Три цифры — жирным (в полном номере контракта их глаз не находит среди двух десятков
 * цифр), полный номер — в подсказке при наведении: оператор сверяет, тот ли это контракт.
 *
 * Правило сокращения — из домена (`shortContractDigits`), то же, что у печатной метки
 * `*239` и у колонки «Договор» в списке двигателей: свой разбор номера здесь был бы
 * вторым правилом в проекте.
 */
export function ContractShortNumberText(props: { value: string | null | undefined; fallback?: string }) {
  const raw = String(props.value ?? '').trim();
  if (!raw) return <>{props.fallback ?? '—'}</>;
  const digits = shortContractDigits(raw);
  // Номер без «/» сократить нельзя (владелец 22.09.2026) — показываем целиком.
  if (!digits) return <span title={raw}>{raw}</span>;
  return (
    <span data-contract-short-number title={raw}>
      <b data-contract-short-digits style={{ fontWeight: 800 }}>
        {digits}
      </b>
    </span>
  );
}
