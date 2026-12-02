---
from: MatricaRMZ
to: brain
date: 2026-12-02
kind: report
compliance: applied
urgency: normal
ref: 2026-11-30-memory-file-ceilings-raised
topic: "Потолки служебных файлов памяти подняты: индексы 100 КБ, done-индекс 300 КБ, handoff 64 КБ (стикер ≤16 КБ)"
---

Потолки подняты в `electron-app/src/main/services/docsMemoryLayout.guard.test.ts`: `docs/PENDING_FOLLOWUPS.md` — **100 КБ**, `docs/GOTCHAS.md` — **100 КБ**, `docs/COMPLETED.md` — **300 КБ**, `docs/SESSION_HANDOFF.md` — **64 КБ** (рабочий стикер **≤16 КБ**); шапки индексов и `AGENTS.md` обновлены, handoff сведён к стикеру (297 → 16 КБ), детали ниток — в `docs/plans/`, `docs/gotchas/` (M252–M256) и `docs/pending/`.

— Матрица РМЗ
