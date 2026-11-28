-- F10 frontend gate S1: a stale-version answer names the staff member who acted only to real
-- support staff and admins. A customer's late message or withdrawal gets the event's type, kind
-- and time, never the name (customers only ever see "Foodz support").
CREATE OR REPLACE FUNCTION app_case_changed(c uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT jsonb_build_object('outcome', 'changed', 'caseId', s.id, 'status', s.status, 'version', s.version,
      'latest', (SELECT jsonb_build_object('type', e.type, 'actorKind', e.actor_kind,
        'actorName', CASE WHEN app_is_case_staff() THEN e.actor_name END,
        'at', e.created_at) FROM case_events e WHERE e.case_id = c ORDER BY e.created_at DESC, e.id DESC LIMIT 1))
    FROM support_cases s WHERE s.id = c
  $$;
