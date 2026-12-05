import { Prisma } from '@prisma/client';
import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import { toPaymentSnapshot, type PaymentRow } from '../../../infrastructure/database/rows';
import { PAYMENT_COLUMNS } from '../../../infrastructure/database/sql-fragments';
import type { Money } from '../../../shared/domain/money';
import type { PaymentRepository } from '../application/ports/payment.repository';
import type { PaymentSnapshot } from '../domain/payment';
import type { PaymentStatus } from '../domain/payment-status';

export class PrismaPaymentRepository implements PaymentRepository {
  constructor(private readonly db: PrismaTx) {}

  async createPendingIfAbsent(input: {
    orderId: string;
    amount: Money;
    providerReference: string;
  }): Promise<PaymentSnapshot> {
    await this.db.$executeRaw`
      INSERT INTO payments (order_id, amount_minor, currency, provider_reference, attempts)
      VALUES (${input.orderId}::uuid, ${input.amount.amountMinor}::bigint, ${input.amount.currency},
              ${input.providerReference}, 1)
      ON CONFLICT (order_id) DO NOTHING`;
    const payment = await this.findByOrderId(input.orderId);
    if (!payment) throw new Error('Payment vanished after insert');
    return payment;
  }

  async findByOrderId(orderId: string): Promise<PaymentSnapshot | null> {
    const rows = await this.db.$queryRaw<PaymentRow[]>(Prisma.sql`
      SELECT ${PAYMENT_COLUMNS} FROM payments p WHERE p.order_id = ${orderId}::uuid`);
    const row = rows[0];
    return row ? toPaymentSnapshot(row) : null;
  }

  async lockByOrderId(orderId: string): Promise<PaymentSnapshot | null> {
    const rows = await this.db.$queryRaw<PaymentRow[]>(Prisma.sql`
      SELECT ${PAYMENT_COLUMNS} FROM payments p
      WHERE p.order_id = ${orderId}::uuid FOR UPDATE OF p`);
    const row = rows[0];
    return row ? toPaymentSnapshot(row) : null;
  }

  async transition(input: {
    paymentId: string;
    from: readonly PaymentStatus[];
    to: PaymentStatus;
    providerTransactionId?: string | null;
    failureReason?: string | null;
    refundReference?: string | null;
  }): Promise<boolean> {
    const from = [...input.from];
    const txId = input.providerTransactionId ?? null;
    const reason = input.failureReason ?? null;
    const refund = input.refundReference ?? null;
    const affected = await this.db.$executeRaw`
      UPDATE payments
      SET status = ${input.to}::payment_status,
          provider_transaction_id = COALESCE(${txId}::text, provider_transaction_id),
          failure_reason = COALESCE(${reason}::text, failure_reason),
          refund_reference = COALESCE(${refund}::text, refund_reference),
          succeeded_at = CASE WHEN ${input.to}::text = 'SUCCEEDED' THEN now() ELSE succeeded_at END,
          refunded_at = CASE WHEN ${input.to}::text = 'REFUNDED' THEN now() ELSE refunded_at END,
          updated_at = now()
      WHERE id = ${input.paymentId}::uuid AND status::text = ANY(${from}::text[])`;
    return affected > 0;
  }

  async beginRetryAttempt(input: {
    paymentId: string;
    providerReference: string;
  }): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      UPDATE payments
      SET status = 'PENDING', attempts = attempts + 1, provider_reference = ${input.providerReference},
          failure_reason = NULL, updated_at = now()
      WHERE id = ${input.paymentId}::uuid AND status = 'FAILED'`;
    return affected > 0;
  }

  async findUnknownOlderThan(input: {
    olderThan: Date;
    limit: number;
  }): Promise<PaymentSnapshot[]> {
    const rows = await this.db.$queryRaw<PaymentRow[]>(Prisma.sql`
      SELECT ${PAYMENT_COLUMNS} FROM payments p
      WHERE p.status = 'UNKNOWN' AND p.updated_at < ${input.olderThan}::timestamptz
      ORDER BY p.updated_at
      LIMIT ${input.limit}`);
    return rows.map(toPaymentSnapshot);
  }
}
