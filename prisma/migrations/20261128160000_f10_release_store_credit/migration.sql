-- F10 acceptance S5.5 / S3.3: a cancelled order's coupon comes back as F5 released it, but a
-- store credit is told by its amount, never its code (M5: the code is never shown). Staff and the
-- cancellation event get `{ "storeCreditCents": 1760 }` for a credit and `{ "code": "KBBQ5" }` for
-- a promo; NULL when the order held none.
CREATE OR REPLACE FUNCTION app_release_order_coupon(target uuid) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  released text;
  credit boolean;
  cents integer;
BEGIN
  released := app_release_order_code(target);
  IF released IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT is_store_credit, value INTO credit, cents FROM coupons WHERE code = released;
  IF credit THEN
    RETURN jsonb_build_object('storeCreditCents', cents);
  END IF;
  RETURN jsonb_build_object('code', released);
END
$$;

REVOKE ALL ON FUNCTION app_release_order_coupon(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_release_order_coupon(uuid) TO foodz_app;
  END IF;
END
$$;
