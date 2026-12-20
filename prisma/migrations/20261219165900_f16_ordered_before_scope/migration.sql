-- F16 security review L1: `app_ordered_before()` answered "did this customer order before?"
-- for any customer to content editors (who read no orders) and to the demo admin (who reads
-- demo people's orders only). It now answers the callers `orders_read` would show that
-- customer's orders to: the platform, and real admins and support; the demo admin only for
-- people shown to the demo. Everyone else gets NULL.
CREATE OR REPLACE FUNCTION app_ordered_before(target_user uuid, target_order uuid, at timestamp(3))
  RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT CASE WHEN app_role() = 'system'
      OR (app_role() IN ('admin', 'support')
        AND (NOT app_is_demo() OR app_shown_to_demo(target_user)))
    THEN EXISTS (
      SELECT 1 FROM orders p
      WHERE p.user_id = target_user AND p.id <> target_order AND p.placed_at IS NOT NULL
        AND p.status NOT IN ('CANCELLED', 'FAILED')
        AND p.placed_at < at
    ) END
  $$;

REVOKE ALL ON FUNCTION app_ordered_before(uuid, uuid, timestamp(3)) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_ordered_before(uuid, uuid, timestamp(3)) TO foodz_app;
  END IF;
END
$$;
