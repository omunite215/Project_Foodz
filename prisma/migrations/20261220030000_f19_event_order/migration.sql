-- F19 (F15 I10): the support cases' and the reviews' histories break a tie between two steps
-- recorded at the same instant by insert order, as the inbox's do (F15 L7), not by random ids.
-- Rows are written by the definer functions only, as before.

ALTER TABLE "case_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
DROP INDEX IF EXISTS "case_events_case_idx";
CREATE INDEX "case_events_case_idx" ON "case_events" ("case_id", "created_at", "seq");

ALTER TABLE "review_events" ADD COLUMN "seq" BIGSERIAL NOT NULL;
DROP INDEX IF EXISTS "review_events_review_idx";
CREATE INDEX "review_events_review_idx" ON "review_events" ("review_id", "created_at" DESC, "seq" DESC);

CREATE OR REPLACE FUNCTION app_case_changed(c uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'changed', 'caseId', s.id, 'status', s.status, 'version', s.version,
      'latest', (SELECT jsonb_build_object('type', e.type, 'actorKind', e.actor_kind,
        'actorName', CASE WHEN app_is_case_staff() THEN e.actor_name END,
        'at', e.created_at) FROM case_events e WHERE e.case_id = c ORDER BY e.created_at DESC, e.seq DESC LIMIT 1))
    FROM support_cases s WHERE s.id = c
  $$;

CREATE OR REPLACE FUNCTION app_review_stale(target uuid, current_version integer) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', CASE WHEN e.actor_kind = 'author' THEN 'changed' ELSE 'stale' END,
      'latestVersion', current_version, 'step', e.kind, 'by', e.actor_name, 'at', app_iso(e.created_at))
    FROM review_events e WHERE e.review_id = target
    ORDER BY e.created_at DESC, e.seq DESC LIMIT 1
  $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON SEQUENCE "case_events_seq_seq", "review_events_seq_seq" FROM foodz_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_readonly') THEN
    REVOKE ALL ON SEQUENCE "case_events_seq_seq", "review_events_seq_seq" FROM foodz_readonly;
  END IF;
END
$$;
