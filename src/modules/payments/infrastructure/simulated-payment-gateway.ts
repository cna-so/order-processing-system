import { Inject, Injectable } from '@nestjs/common';
import { PrismaService, type PrismaTx } from '../../../infrastructure/database/prisma.service';
import type {
  ChargeOutcome,
  ChargeRequest,
  LookupOutcome,
  PaymentGateway,
  RefundRequest,
} from '../application/ports/payment-gateway';

export type PlannedOutcome = 'SUCCEEDED' | 'DECLINED' | 'TIMEOUT_SUCCEEDED' | 'TIMEOUT_DECLINED';

/**
 * Deterministic rules read from the order's payment reference:
 *   FAIL            -> declined
 *   TIMEOUT         -> the provider charges, but the response is lost (client sees UNKNOWN)
 *   TIMEOUT + FAIL  -> the provider declines, response lost
 */
export function planOutcome(reference: string | null): PlannedOutcome {
  const text = (reference ?? '').toUpperCase();
  const timeout = text.includes('TIMEOUT');
  const decline = text.includes('FAIL');
  if (timeout) return decline ? 'TIMEOUT_DECLINED' : 'TIMEOUT_SUCCEEDED';
  return decline ? 'DECLINED' : 'SUCCEEDED';
}

export function toChargeOutcome(status: string, providerReference: string): ChargeOutcome {
  switch (status) {
    case 'SUCCEEDED':
      return { kind: 'SUCCEEDED', transactionId: `txn_${providerReference}` };
    case 'DECLINED':
      return { kind: 'DECLINED', reason: 'Card declined (simulated)' };
    default:
      return { kind: 'UNKNOWN' };
  }
}

/** The first lookup of a "lost response" charge is still PENDING; later lookups reveal the truth. */
export function toLookupOutcome(
  status: string,
  previousLookups: number,
  providerReference: string,
): LookupOutcome {
  const lostResponse = status.startsWith('TIMEOUT_');
  if (lostResponse && previousLookups === 0) return { kind: 'PENDING' };
  if (status === 'SUCCEEDED' || status === 'TIMEOUT_SUCCEEDED') {
    return { kind: 'SUCCEEDED', transactionId: `txn_${providerReference}` };
  }
  return { kind: 'DECLINED', reason: 'Card declined (simulated)' };
}

/**
 * Stands in for a remote payment provider. Its state lives in `simulated_provider_charges`
 * only for local convenience; the application treats it as an external system. Charges are
 * idempotent per providerReference: a repeated call returns the original result.
 */
@Injectable()
export class SimulatedPaymentGateway implements PaymentGateway {
  constructor(@Inject(PrismaService) private readonly db: PrismaTx) {}

  async charge(request: ChargeRequest): Promise<ChargeOutcome> {
    const planned = planOutcome(request.customerReference);
    await this.db.$executeRaw`
      INSERT INTO simulated_provider_charges (provider_reference, status, amount_minor, currency)
      VALUES (${request.providerReference}, ${planned}, ${request.amount.amountMinor}::bigint, ${request.amount.currency})
      ON CONFLICT (provider_reference) DO NOTHING`;
    const rows = await this.db.$queryRaw<{ status: string }[]>`
      SELECT status FROM simulated_provider_charges WHERE provider_reference = ${request.providerReference}`;
    const row = rows[0];
    if (!row) return { kind: 'UNKNOWN' };
    return toChargeOutcome(row.status, request.providerReference);
  }

  async lookup(providerReference: string): Promise<LookupOutcome> {
    const rows = await this.db.$queryRaw<{ status: string; previous_lookups: number }[]>`
      UPDATE simulated_provider_charges
      SET lookup_count = lookup_count + 1
      WHERE provider_reference = ${providerReference}
      RETURNING status, (lookup_count - 1) AS previous_lookups`;
    const row = rows[0];
    if (!row) return { kind: 'NOT_FOUND' };
    return toLookupOutcome(row.status, row.previous_lookups, providerReference);
  }

  /** Idempotent by construction: the refund reference is derived from the charge reference. */
  async refund(request: RefundRequest): Promise<{ refundReference: string }> {
    return { refundReference: `refund_${request.providerReference}` };
  }
}
