-- F12 security gate, backend round: S2, S3, S4 and S6.

-- ---------------------------------------------------------------- S2: uses for the demo admin

-- The demo admin is a shared login: like the store-credit view and F5's order masking, it reads
-- only sample and demo customers' uses, never a real customer's order.
CREATE OR REPLACE VIEW coupon_use_directory WITH (security_barrier = true) AS
SELECT
  r.id AS redemption_id,
  r.coupon_id,
  r.order_id,
  o.number AS order_number,
  o.status::text AS order_status,
  o.cancel_reason,
  o.payment_method::text AS payment_method,
  o.placed_at,
  o.created_at AS order_created_at,
  o.total_cents,
  o.discount_cents AS food_discount_cents,
  o.delivery_discount_cents,
  r.discount_cents,
  r.status::text AS redemption_status,
  r.created_at,
  CASE WHEN m.masked THEN NULL ELSE r.user_id END AS user_id,
  CASE WHEN m.masked THEN mask_name(u.name) ELSE u.name END AS customer_name,
  CASE WHEN m.masked THEN false ELSE coalesce(u.banned, false) END AS banned,
  m.masked,
  NOT EXISTS (
    SELECT 1 FROM orders p
    WHERE p.user_id = o.user_id AND p.id <> o.id AND p.placed_at IS NOT NULL
      AND p.status NOT IN ('CANCELLED', 'FAILED')
      AND p.placed_at < coalesce(o.placed_at, o.created_at)
  ) AS first_order
FROM coupon_redemptions r
JOIN coupons c ON c.id = r.coupon_id
JOIN orders o ON o.id = r.order_id
JOIN users u ON u.id = r.user_id
CROSS JOIN LATERAL (SELECT app_masks_owner(r.user_id) AS masked) m
WHERE NOT c.is_store_credit
  AND ((SELECT app_role()) = 'system'
    OR ((SELECT app_role()) IN ('admin', 'support')
      AND (NOT (SELECT app_is_demo()) OR app_shown_to_demo(r.user_id))));

-- ---------------------------------------------------------------- S3: staff names only

CREATE OR REPLACE FUNCTION app_staff_names(ids uuid[]) RETURNS TABLE (id uuid, name text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT u.id, CASE WHEN app_masks_owner(u.id) THEN mask_name(u.name) ELSE u.name END
    FROM users u
    WHERE u.id = ANY (ids) AND u.role NOT IN ('customer', 'partner')
      AND app_role() IN ('admin', 'content_editor', 'support', 'system')
  $$;

-- ---------------------------------------------------------------- S6: pictures on this site

-- A picture on this site is an image file under the public image folders, so a banner never
-- makes a visitor's browser call a page or an API with its cookies.
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_image_url";
ALTER TABLE "campaigns"
  ADD CONSTRAINT "campaigns_image_url" CHECK ("image_url" IS NULL
    OR (("image_url" ~ '^/(images|Menu|Home|Blog|illustrations|Icons|Logo)/([A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+[.](webp|png|jpe?g|gif|svg|avif)$'
      OR "image_url" ~ '^https://[^[:space:][:cntrl:]]+$')
      AND length("image_url") <= 2048)) NOT VALID;

-- ---------------------------------------------------------------- S4: history fields checked

-- The writer keeps its body; this entry checks what it would record as history first. Who may
-- write is still the writer's first answer. A version kind other than created, saved or
-- duplicated, or a duplicate's kind without its source, is a caller's mistake
-- (`invalid-history`); a restore naming no version of this campaign, or a duplicate naming no
-- campaign, finds nothing (`not-found`). A picture on this site must be an image file under the
-- image folders.
ALTER FUNCTION app_save_campaign(jsonb) RENAME TO app_write_campaign;
REVOKE ALL ON FUNCTION app_write_campaign(jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    REVOKE ALL ON FUNCTION app_write_campaign(jsonb) FROM foodz_app;
  END IF;
END
$$;

CREATE FUNCTION app_save_campaign(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
  AS $$
DECLARE
  ver_kind text := p ->> 'kind';
  target text := nullif(p ->> 'campaignId', '');
  restored text := nullif(p ->> 'restoredFrom', '');
  duplicated text := nullif(p ->> 'duplicatedFrom', '');
  picture text := nullif(p ->> 'imageUrl', '');
  uuid_shape constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  IF (SELECT app_role()) NOT IN ('admin', 'content_editor') OR (SELECT app_is_demo()) THEN
    RETURN app_write_campaign(p);
  END IF;
  IF (ver_kind IS NOT NULL AND ver_kind NOT IN ('created', 'saved', 'duplicated'))
    OR (coalesce(ver_kind, '') = 'duplicated') <> (duplicated IS NOT NULL)
    OR (duplicated IS NOT NULL AND target IS NOT NULL)
    OR (restored IS NOT NULL AND (target IS NULL OR restored !~ '^[0-9]{1,9}$')) THEN
    RETURN jsonb_build_object('outcome', 'invalid-history');
  END IF;
  IF duplicated IS NOT NULL AND (duplicated !~ uuid_shape
    OR NOT EXISTS (SELECT 1 FROM campaigns WHERE id = duplicated::uuid)) THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF restored IS NOT NULL AND (target !~ uuid_shape
    OR NOT EXISTS (SELECT 1 FROM campaign_versions v
      WHERE v.campaign_id = target::uuid AND v.version = restored::integer)) THEN
    RETURN jsonb_build_object('outcome', 'not-found');
  END IF;
  IF picture IS NOT NULL AND left(picture, 1) = '/'
    AND picture !~ '^/(images|Menu|Home|Blog|illustrations|Icons|Logo)/([A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+[.](webp|png|jpe?g|gif|svg|avif)$' THEN
    RETURN jsonb_build_object('outcome', 'invalid', 'problems',
      jsonb_build_array(jsonb_build_object('field', 'picture', 'code', 'IMAGE_LINK_INVALID')));
  END IF;
  RETURN app_write_campaign(p);
END
$$;

REVOKE ALL ON FUNCTION app_save_campaign(jsonb) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'foodz_app') THEN
    GRANT EXECUTE ON FUNCTION app_save_campaign(jsonb) TO foodz_app;
  END IF;
END
$$;
