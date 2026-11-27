import type { Tx } from './earnings';

/**
 * F10 rows keep their order, partner and delivery (RESTRICT), so a seed that deletes its own
 * fixtures clears these first: refund payments, unused credit issued by the cases (used credit
 * stays and loses its case link), then the cases with everything under them. Runs as the owner.
 */
export async function clearSupportRows(
  tx: Tx,
  scope: {
    orderIds?: readonly string[];
    partnerIds?: readonly string[];
    caseNumbers?: readonly number[];
  },
) {
  const orderIds = [...(scope.orderIds ?? [])];
  const partnerIds = [...(scope.partnerIds ?? [])];
  const numbers = [...(scope.caseNumbers ?? [])];
  if (orderIds.length + partnerIds.length + numbers.length === 0) return;
  const cases = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM support_cases
    WHERE order_id = ANY (${orderIds}::uuid[]) OR partner_id = ANY (${partnerIds}::uuid[])
      OR number = ANY (${numbers}::bigint[])`;
  const caseIds = cases.map((row) => row.id);
  await tx.$executeRaw`
    DELETE FROM refund_payments
    WHERE case_id = ANY (${caseIds}::uuid[]) OR order_id = ANY (${orderIds}::uuid[])`;
  await tx.$executeRaw`
    UPDATE coupons c SET refund_case_id = NULL, updated_at = now()
    WHERE c.refund_case_id = ANY (${caseIds}::uuid[])
      AND EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id)`;
  await tx.$executeRaw`
    DELETE FROM coupons c
    WHERE c.refund_case_id = ANY (${caseIds}::uuid[]) AND c.is_store_credit
      AND NOT EXISTS (SELECT 1 FROM coupon_redemptions r WHERE r.coupon_id = c.id)`;
  await tx.$executeRaw`DELETE FROM support_cases WHERE id = ANY (${caseIds}::uuid[])`;
}
