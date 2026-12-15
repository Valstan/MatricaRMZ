#!/usr/bin/env bash
# Бэкап перед миграцией «не-двигателей» в изделия (заказ владельца 09.12.2026).
#
# ЗАЧЕМ ОТДЕЛЬНЫЙ СКРИПТ: миграция переводит карточки двигателей в карточки
# изделий — это запись в БОЕВЫЕ данные. По заказу владельца такая запись идёт
# только с бэкапом и с возможностью отката. Этот скрипт делает ЛОКАЛЬНЫЙ бэкап
# (без выгрузки наружу): дамп целевых таблиц + машинно-читаемый снимок строк,
# которые миграция собирается перевести.
#
# Бэкап НИКУДА не отправляется — он остаётся на машине, с которого запущен.
# Отправка наружу — отдельное решение владельца (и отдельный скрипт:
# scripts/prod-ops/backup-encrypted.sh, ежедневный шифрованный).
#
# ИСПОЛЬЗОВАНИЕ:
#   node scripts/prod-ops/backup-product-migration.mjs --out <dir>
#
# РЕЗУЛЬТАТ (в <dir>):
#   db.dump                          — pg_dump целевых таблиц (custom format)
#   product-migration-snapshot.json  — машинный снимок (JSON) для отката
#   MANIFEST.txt                     — что и когда снято

set -euo pipefail

OUT_DIR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUT_DIR="${2:-}"; shift 2 ;;
    --out=*) OUT_DIR="${1#*=}"; shift ;;
    -h|--help)
      sed -n '2,25p' "$0"
      exit 0
      ;;
    *) echo "неизвестный аргумент: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$OUT_DIR" ]] || { echo "нужен --out <dir>" >&2; exit 2; }

# Канонический env-файл боевого контура — тот же, что у ежедневного бэкапа.
ENV_FILE="${MATRICA_ENV_FILE:-$(dirname "$0")/../../backend-api/.env}"
# shellcheck disable=SC1090
[[ -r "$ENV_FILE" ]] || { echo "не читается env-файл: $ENV_FILE" >&2; exit 2; }
set -a; . "$ENV_FILE"; set +a

[[ -n "${PGUSER:-}" && -n "${PGPASSWORD:-}" && -n "${PGDATABASE:-}" ]] || {
  echo "PG env vars missing (PGUSER/PGPASSWORD/PGDATABASE)" >&2
  exit 2
}

command -v pg_dump >/dev/null 2>&1 || { echo "pg_dump не найден в PATH" >&2; exit 2; }

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_DIR="${OUT_DIR%/}/product-migration-${STAMP}"
mkdir -p "$TARGET_DIR"

echo "бэкап миграции → $TARGET_DIR"

# 1. Дамп целевых таблиц. Список — те таблицы, которых касается перевод:
#    карточка двигателя, оболочка карточки, справочник типов, журнал операций
#    (история изделия!), строки листа деталей и строки производственной программы.
PGPASSWORD="$PGPASSWORD" pg_dump \
  -h "${PGHOST:-127.0.0.1}" \
  -p "${PGPORT:-5432}" \
  -U "$PGUSER" \
  -d "$PGDATABASE" \
  --format=custom --no-owner --no-privileges \
  --table=erp_engine_cards \
  --table=entities \
  --table=entity_types \
  --table=operations \
  --table=erp_engine_inventory_lines \
  --table=erp_production_program_rows \
  --file="$TARGET_DIR/db.dump" \
  || { echo "pg_dump не удался" >&2; exit 1; }

# 2. Машинный снимок строк, которые миграция собирается перевести.
#    Снимок нужен для отката: по дампу откат неудобен, а по снимку — точен.
PGPASSWORD="$PGPASSWORD" psql \
  -h "${PGHOST:-127.0.0.1}" \
  -p "${PGPORT:-5432}" \
  -U "$PGUSER" \
  -d "$PGDATABASE" \
  -t -A -F $'\t' \
  -c "SELECT json_build_object(
         'takenAt', to_char(now() at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'),
         'engineTypeIds', COALESCE((SELECT json_agg(id) FROM entity_types WHERE code='engine'), '[]'::json),
         'productTypeId', (SELECT id FROM entity_types WHERE code='product_item'),
         'cards', COALESCE((SELECT json_agg(c ORDER BY c->>'id') FROM (
              SELECT json_build_object(
                'id', c.id,
                'engineNumber', c.engine_number,
                'engineBrand', c.engine_brand,
                'engineBrandId', c.engine_brand_id,
                'engineNote', c.engine_note,
                'contractId', c.contract_id,
                'contractSectionNumber', c.contract_section_number,
                'customerId', c.customer_id,
                'workshopId', c.workshop_id,
                'arrivalDate', c.arrival_date,
                'shippingDate', c.shipping_date,
                'createdAt', c.created_at,
                'updatedAt', c.updated_at,
                'deletedAt', c.deleted_at
              ) AS c
            FROM erp_engine_cards c
            WHERE c.deleted_at IS NULL
         ) s), '[]'::json)
       )" \
  > "$TARGET_DIR/product-migration-snapshot.json"

# 3. Манифест — что, когда и откуда снято.
cat > "$TARGET_DIR/MANIFEST.txt" <<EOF
Бэкап перед миграцией «не-двигателей» в изделия (заказ владельца 09.12.2026).

Снят:        $STAMP (UTC)
База:        ${PGDATABASE}@${PGHOST:-127.0.0.1}:${PGPORT:-5432}
Таблицы:     erp_engine_cards, entities, entity_types, operations,
             erp_engine_inventory_lines, erp_production_program_rows

Откат:       node backend-api/scripts/migrate-non-engines-to-products.mjs \
               --rollback --backup $TARGET_DIR

ВНИМАНИЕ: миграция к боевым данным не применена без отдельного решения владельца.
EOF

echo "готово:"
ls -la "$TARGET_DIR"
echo
echo "Откат: node backend-api/scripts/migrate-non-engines-to-products.mjs --rollback --backup $TARGET_DIR"
