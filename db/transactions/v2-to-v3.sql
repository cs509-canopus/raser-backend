-- RASER database migration: schema v2 -> v3
-- Created: 2026-12-10
--
-- Upgrades a database created from db/schema/v2.sql to match db/schema/v3.sql while keeping
-- all existing data. Runs as a single transaction: if any statement fails, nothing changes.
--
--   scripts/db-connect.sh -f db/transactions/v2-to-v3.sql

BEGIN;

-- Lets a paper be withdrawn (kept in the table, just marked) separately from being closed
ALTER TABLE papers
    ADD COLUMN is_withdrawn BOOLEAN NOT NULL DEFAULT false;

COMMIT;
