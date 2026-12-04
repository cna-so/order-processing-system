-- Business invariants and indexes that Prisma's schema language cannot express.
-- These are the last line of defence: correct application code never trips them.

-- products
ALTER TABLE "products" ADD CONSTRAINT "products_price_nonneg_chk" CHECK ("price_minor" >= 0);
ALTER TABLE "products" ADD CONSTRAINT "products_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "products" ADD CONSTRAINT "products_subscription_days_chk"
  CHECK ("type" <> 'SUBSCRIPTION' OR "subscription_days" > 0);

-- inventory: overselling and negative stock are impossible at the storage level
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_on_hand_nonneg_chk" CHECK ("on_hand" >= 0);
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_reserved_nonneg_chk" CHECK ("reserved" >= 0);
ALTER TABLE "inventory" ADD CONSTRAINT "inventory_reserved_lte_on_hand_chk" CHECK ("reserved" <= "on_hand");

-- orders
ALTER TABLE "orders" ADD CONSTRAINT "orders_total_nonneg_chk" CHECK ("total_minor" >= 0);
ALTER TABLE "orders" ADD CONSTRAINT "orders_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$');

-- order_items
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_quantity_pos_chk" CHECK ("quantity" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_unit_price_nonneg_chk" CHECK ("unit_price_minor" >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_line_total_chk"
  CHECK ("line_total_minor" = "unit_price_minor" * "quantity");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_attempts_nonneg_chk" CHECK ("attempts" >= 0);
-- An item is PROCESSING exactly when it has a lock owner and a lease.
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_lease_coherence_chk"
  CHECK (("status" = 'PROCESSING') = ("locked_by" IS NOT NULL AND "lease_expires_at" IS NOT NULL));

-- payments
ALTER TABLE "payments" ADD CONSTRAINT "payments_amount_nonneg_chk" CHECK ("amount_minor" >= 0);
ALTER TABLE "payments" ADD CONSTRAINT "payments_succeeded_at_chk"
  CHECK ("status" NOT IN ('SUCCEEDED', 'REFUNDED') OR "succeeded_at" IS NOT NULL);
ALTER TABLE "payments" ADD CONSTRAINT "payments_refunded_at_chk"
  CHECK ("status" <> 'REFUNDED' OR "refunded_at" IS NOT NULL);

-- reservations and grants
ALTER TABLE "inventory_reservations" ADD CONSTRAINT "inventory_reservations_quantity_pos_chk" CHECK ("quantity" > 0);
ALTER TABLE "subscription_grants" ADD CONSTRAINT "subscription_grants_days_pos_chk" CHECK ("days" > 0);

-- Partial indexes: keep hot work-queue scans tiny
CREATE INDEX "order_items_lease_idx" ON "order_items"("lease_expires_at") WHERE "status" = 'PROCESSING';
CREATE INDEX "order_items_pending_idx" ON "order_items"("next_attempt_at") WHERE "status" = 'PENDING';
CREATE INDEX "outbox_events_unpublished_idx" ON "outbox_events"("available_at", "created_at") WHERE "published_at" IS NULL;
CREATE INDEX "payments_unknown_idx" ON "payments"("updated_at") WHERE "status" = 'UNKNOWN';

-- order_events is an append-only audit log
CREATE FUNCTION "order_events_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'order_events is append-only (% not allowed)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "order_events_no_update_delete"
  BEFORE UPDATE OR DELETE ON "order_events"
  FOR EACH ROW EXECUTE FUNCTION "order_events_immutable"();
