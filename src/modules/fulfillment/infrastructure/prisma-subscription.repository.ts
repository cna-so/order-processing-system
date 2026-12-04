import type { PrismaTx } from '../../../infrastructure/database/prisma.service';
import type {
  SubscriptionGrantResult,
  SubscriptionRepository,
} from '../application/ports/subscription.repository';

const DAY_MS = 86_400_000;

export class PrismaSubscriptionRepository implements SubscriptionRepository {
  constructor(private readonly db: PrismaTx) {}

  async applyExtension(input: {
    orderItemId: string;
    customerId: string;
    productId: string;
    days: number;
    now: Date;
  }): Promise<SubscriptionGrantResult> {
    const existing = await this.db.$queryRaw<
      { subscription_id: string; period_start: Date; period_end: Date }[]
    >`
      SELECT subscription_id, period_start, period_end
      FROM subscription_grants WHERE order_item_id = ${input.orderItemId}::uuid`;
    const replay = existing[0];
    if (replay) {
      return {
        subscriptionId: replay.subscription_id,
        periodStart: replay.period_start,
        periodEnd: replay.period_end,
        created: false,
      };
    }

    // New end = GREATEST(current end, now) + days; the row lock serialises concurrent extensions.
    const upserted = await this.db.$queryRaw<{ id: string; current_period_end: Date }[]>`
      INSERT INTO subscriptions (customer_id, product_id, status, current_period_end)
      VALUES (${input.customerId}, ${input.productId}::uuid, 'ACTIVE',
              ${input.now}::timestamptz + make_interval(days => ${input.days}::int))
      ON CONFLICT (customer_id, product_id) DO UPDATE
        SET current_period_end = GREATEST(subscriptions.current_period_end, ${input.now}::timestamptz)
                                 + make_interval(days => ${input.days}::int),
            status = 'ACTIVE',
            updated_at = now()
      RETURNING id, current_period_end`;
    const subscription = upserted[0];
    if (!subscription) throw new Error('Subscription upsert returned no row');

    const periodEnd = subscription.current_period_end;
    const periodStart = new Date(periodEnd.getTime() - input.days * DAY_MS);

    // UNIQUE(order_item_id): a concurrent replay of the same item fails here and rolls back.
    await this.db.$executeRaw`
      INSERT INTO subscription_grants (order_item_id, subscription_id, days, period_start, period_end)
      VALUES (${input.orderItemId}::uuid, ${subscription.id}::uuid, ${input.days},
              ${periodStart}::timestamptz, ${periodEnd}::timestamptz)`;

    return { subscriptionId: subscription.id, periodStart, periodEnd, created: true };
  }

  async revertExtension(orderItemId: string, now: Date): Promise<boolean> {
    const affected = await this.db.$executeRaw`
      WITH reverted AS (
        UPDATE subscription_grants SET reverted_at = ${now}::timestamptz
        WHERE order_item_id = ${orderItemId}::uuid AND reverted_at IS NULL
        RETURNING subscription_id, days
      )
      UPDATE subscriptions AS s
      SET current_period_end = GREATEST(s.current_period_end - make_interval(days => r.days), ${now}::timestamptz),
          updated_at = now()
      FROM reverted AS r
      WHERE s.id = r.subscription_id`;
    return affected > 0;
  }
}
