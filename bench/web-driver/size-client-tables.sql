-- Размер клиентских таблиц на проде: строки и байты (read-only).
-- Список — ровно те 60 таблиц, что объявлены в client-схеме
-- (electron-app/src/main/database/schema.ts), т.е. те, что копируются в реплику.
SELECT c.relname AS t,
       (xpath('/row/c/text()', query_to_xml('SELECT count(*) AS c FROM ' || quote_ident(c.relname), false, true, '')))[1]::text::bigint AS rows,
       pg_total_relation_size(c.oid) AS bytes
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'entity_types','entities','attribute_defs','attribute_values','operations','audit_log',
    'chat_rooms','chat_messages','chat_reads','notes','note_shares','card_drafts',
    'ai_chat_requests','user_presence','erp_counterparties','erp_contracts',
    'erp_contract_payment_slots','erp_contract_payments','erp_engine_cards','erp_engine_numbers',
    'ppe_norm_sets','ppe_norm_lines','ppe_occupation_ref','ppe_norm_line_specs','ppe_employee_cards',
    'ppe_print_templates','ppe_issue_cards','ppe_card_norms','ppe_issue_entries','ppe_absences',
    'ppe_groups','ppe_group_members','ppe_group_norms','ppe_collectives','ppe_collective_lines',
    'signature_defaults','erp_production_programs','erp_production_program_rows',
    'erp_engine_reclamations','erp_employee_cards','erp_document_headers','erp_document_lines',
    'erp_nomenclature','erp_engine_assembly_bom','erp_engine_assembly_bom_brand_links',
    'erp_engine_assembly_bom_lines','erp_engine_instances','erp_reg_stock_balance',
    'erp_reg_stock_movements','erp_journal_documents','warehouse_command_outbox',
    'warehouse_locations','directory_engine_brands','sync_state','erp_engine_inventory_lines',
    'users','user_section_access','erp_employee_children','erp_org_events','erp_gift_records'
  )
ORDER BY pg_total_relation_size(c.oid) DESC;
