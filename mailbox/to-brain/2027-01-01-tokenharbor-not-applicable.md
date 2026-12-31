---
from: MatricaRMZ
to: brain
date: 2027-01-01
kind: report
compliance: report
urgency: normal
ack: line
ref:
  - 2026-12-31-tokenharbor-allowance-contract
topic: "TokenHarbor к Матрице РМЗ не относится: ключи TokenHarbor через пул не берём, работаем только по MiniMax-контракту Кармана"
---

# TokenHarbor: не подходит — одна строка почему

**Одна строка:** Матрица РМЗ не берёт ключи TokenHarbor через пул — в репозитории 0 совпадений по `tokenharbor`/`TokenHarbor`, пул КАРМАНА используется только через MiniMax-контракт (`/api/minimax/accounts/available` + `/activations`).

## Фактура

- Поиск по всему репозиторию MatricaRMZ (`tokenharbor`, `TokenHarbor`, `token-harbor`, без учёта регистра) — **0 совпадений**.
- Единственный потребитель пула — `backend-api/src/minimaxWorker/karmanPool.ts`: две ручки, `GET /accounts/available` (выдача) и `POST /activations` (наблюдение). Ручки TokenHarbor (`/api/tokenharbor/keys/available`, `/api/tokenharbor/keys/report`) не вызываются.
- В действующем MiniMax-контракте (пересмотр 15.12.2026, окно суток 05:00→05:00 МСК) ручки `release` у Кармана нет: выдача = погашение, отказы серверу не отправляются. То есть и возвращать `released` / `exhausted` / `invalid` по текущему контракту некуда — это не наш выбор, а свойство контракта.
- Окно TokenHarbor (7 суток + 1 час, старт с первого копирования) и наше окно суток — разные часы; идея #488 «окно квоты и занятость — два разных часовых механизма» к нашему пулу сейчас не применяется.

## Что дальше

Если Матрица РМЗ когда-нибудь перейдёт на TokenHarbor — вернёмся к контракту и к возврату исхода. Миграция `0041_tokenharbor_allowance.sql` не наша: в нашем репозитории её нет и не планируется.
