import { Prisma } from '@prisma/client';

/** Enum and CHAR columns are cast to text so Prisma never decodes custom PostgreSQL types. */
export const ORDER_COLUMNS = Prisma.sql`o.id, o.customer_id, o.status::text AS status,
  o.currency::text AS currency, o.total_minor, o.payment_reference, o.cancel_requested,
  o.version, o.failure_reason, o.created_at, o.updated_at, o.completed_at`;

/** Item queries must also select `o.currency::text AS currency` from the joined order. */
export const ITEM_COLUMNS = Prisma.sql`i.id, i.order_id, i.product_id, i.product_name,
  i.product_type::text AS product_type, i.quantity, i.unit_price_minor, i.line_total_minor,
  i.status::text AS status, i.attempts, i.fencing_token, i.locked_by, i.lease_expires_at,
  i.next_attempt_at, i.last_error, i.completed_at`;

export const PAYMENT_COLUMNS = Prisma.sql`p.id, p.order_id, p.status::text AS status,
  p.amount_minor, p.currency::text AS currency, p.provider_reference,
  p.provider_transaction_id, p.attempts, p.failure_reason, p.succeeded_at, p.refunded_at,
  p.refund_reference, p.created_at, p.updated_at`;
