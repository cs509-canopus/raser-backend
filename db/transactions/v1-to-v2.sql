-- RASER database migration: schema v1 -> v2
-- Created: 2026-12-03
--
-- Upgrades a database created from db/schema/v1.sql to match db/schema/v2.sql while keeping
-- all existing data. Runs as a single transaction: if any statement fails, nothing changes.
--
--   scripts/db-connect.sh -f db/transactions/v1-to-v2.sql

BEGIN;

-- User IDs (Cognito sub) become TEXT instead of UUID.
-- Foreign keys between the user ID columns must be dropped while their types change.
ALTER TABLE journals          DROP CONSTRAINT journals_owner_fk;
ALTER TABLE rubrics           DROP CONSTRAINT rubrics_designer_fk;
ALTER TABLE rubric_designers  DROP CONSTRAINT rubric_designers_id_fk;
ALTER TABLE journal_designers DROP CONSTRAINT journal_designers_id_fk;

ALTER TABLE users             ALTER COLUMN id          TYPE TEXT USING id::text;
ALTER TABLE rubric_designers  ALTER COLUMN id          TYPE TEXT USING id::text;
ALTER TABLE journal_designers ALTER COLUMN id          TYPE TEXT USING id::text;
ALTER TABLE journals          ALTER COLUMN owner_id    TYPE TEXT USING owner_id::text;
ALTER TABLE rubrics           ALTER COLUMN designer_id TYPE TEXT USING designer_id::text;

ALTER TABLE rubric_designers
    ADD CONSTRAINT rubric_designers_id_fk FOREIGN KEY (id) REFERENCES users (id) ON DELETE CASCADE;
ALTER TABLE journal_designers
    ADD CONSTRAINT journal_designers_id_fk FOREIGN KEY (id) REFERENCES users (id) ON DELETE CASCADE;
ALTER TABLE journals
    ADD CONSTRAINT journals_owner_fk FOREIGN KEY (owner_id) REFERENCES journal_designers (id) ON DELETE RESTRICT;
ALTER TABLE rubrics
    ADD CONSTRAINT rubrics_designer_fk FOREIGN KEY (designer_id) REFERENCES rubric_designers (id) ON DELETE RESTRICT;

-- Optional user profile info
ALTER TABLE users
    ADD COLUMN name  TEXT,
    ADD COLUMN email TEXT;

-- Rubric deprecation date and status. Existing deprecated rubrics keep a NULL
-- deprecation_date; the trigger still marks them deprecated through replaced_by_id.
ALTER TABLE rubrics
    ADD COLUMN deprecation_date TIMESTAMPTZ,
    ADD COLUMN status           TEXT NOT NULL DEFAULT 'draft',
    ADD CONSTRAINT rubrics_status_check CHECK (status IN ('draft', 'published', 'deprecated')),
    ADD CONSTRAINT rubrics_deprecation_check CHECK (deprecation_date IS NULL OR publication_date IS NOT NULL);

-- Keeps rubrics.status in sync with the dates. Rubrics deprecated before deprecation_date
-- existed only have replaced_by_id set, so either one counts as deprecated.
CREATE FUNCTION set_rubric_status() RETURNS trigger AS $$
BEGIN
    NEW.status := CASE
        WHEN NEW.deprecation_date IS NOT NULL OR NEW.replaced_by_id IS NOT NULL THEN 'deprecated'
        WHEN NEW.publication_date IS NOT NULL THEN 'published'
        ELSE 'draft'
    END;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER rubrics_set_status
    BEFORE INSERT OR UPDATE ON rubrics
    FOR EACH ROW EXECUTE FUNCTION set_rubric_status();

-- Fire the trigger on every existing rubric to fill in its status
UPDATE rubrics SET status = status;

COMMIT;
