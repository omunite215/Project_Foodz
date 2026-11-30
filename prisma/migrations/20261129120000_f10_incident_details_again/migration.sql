-- F10 partner acceptance B1: details sent again for a kind he already reported add to that
-- report (design 2.4) instead of being dropped as a replay. The same request sent twice is
-- still one report: the idempotency key answers it first, in app_file_incident.
CREATE OR REPLACE FUNCTION app_open_incident(d deliveries, k text, stage text, details text, upload_ids uuid[], key uuid, j jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  inc partner_incidents%ROWTYPE;
  made uuid;
  me_partner uuid := app_partner_id();
BEGIN
  -- Gate S5: a report is the reporting courier's own; another courier on the same delivery files his.
  SELECT * INTO inc FROM partner_incidents WHERE delivery_id = d.id AND kind = k AND partner_id = me_partner FOR UPDATE;
  IF FOUND THEN
    IF (details IS NOT NULL OR coalesce(cardinality(upload_ids), 0) > 0)
      AND (SELECT status FROM support_cases WHERE id = inc.case_id) IN ('SENT', 'IN_REVIEW') THEN
      -- Details sent again for the same kind add to the report (design 2.4): a new note follows
      -- the earlier one, or replaces it when both wouldn't fit the 500 characters.
      UPDATE partner_incidents SET
        note = CASE
          WHEN details IS NULL THEN inc.note
          WHEN inc.note IS NULL OR inc.note = details THEN details
          WHEN char_length(inc.note || E'\n\n' || details) <= 500 THEN inc.note || E'\n\n' || details
          ELSE details
        END,
        details_at = app_now()
      WHERE case_id = inc.case_id;
      IF app_attach_photos(inc.case_id, NULL, upload_ids, 'REPORT_PHOTO', 'partner', 3) < 0 THEN
        RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
      END IF;
      UPDATE support_cases SET updated_at = app_now() WHERE id = inc.case_id;
      RETURN jsonb_build_object('outcome', 'details-added', 'caseId', inc.case_id, 'urgent', inc.urgent);
    END IF;
    RETURN jsonb_build_object('outcome', 'replayed', 'caseId', inc.case_id, 'urgent', inc.urgent);
  END IF;
  made := app_new_case('FROM_COURIER', d.order_id, NULL, me_partner, 'partner', key, j);
  INSERT INTO partner_incidents (case_id, partner_id, delivery_id, order_id, kind, stage, urgent, note, details_at, created_at, pool)
  VALUES (made, me_partner, d.id, d.order_id, k, stage, k IN ('accident', 'unsafe'), details,
    CASE WHEN details IS NOT NULL OR coalesce(cardinality(upload_ids), 0) > 0 THEN app_now() END, app_now(), app_caller_pool());
  IF app_attach_photos(made, NULL, upload_ids, 'REPORT_PHOTO', 'partner', 3) < 0 THEN
    RAISE EXCEPTION 'bad-uploads' USING ERRCODE = 'P0001', HINT = 'bad-uploads';
  END IF;
  RETURN jsonb_build_object('outcome', 'filed', 'caseId', made, 'urgent', k IN ('accident', 'unsafe'));
END
$$;
