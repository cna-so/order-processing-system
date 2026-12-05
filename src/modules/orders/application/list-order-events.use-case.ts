import { Inject, Injectable } from '@nestjs/common';
import type { OrderEventRepository } from '../../events/application/ports/order-event.repository';
import { ORDER_EVENT_REPOSITORY } from '../../events/application/ports/order-event.tokens';
import type { OrderEventRecord } from '../../events/domain/order-event';
import { ORDER_QUERY_REPOSITORY, type OrderQueryRepository } from './ports/order-query.repository';
import { OrderNotFoundError } from '../domain/order.errors';

const MAX_EVENTS_PER_PAGE = 100;

@Injectable()
export class ListOrderEventsUseCase {
  constructor(
    @Inject(ORDER_EVENT_REPOSITORY) private readonly events: OrderEventRepository,
    @Inject(ORDER_QUERY_REPOSITORY) private readonly queries: OrderQueryRepository,
  ) {}

  async execute(input: {
    orderId: string;
    afterId?: string;
    limit?: number;
  }): Promise<OrderEventRecord[]> {
    const events = await this.events.list({
      orderId: input.orderId,
      afterId: input.afterId ? BigInt(input.afterId) : undefined,
      limit: Math.min(input.limit ?? 50, MAX_EVENTS_PER_PAGE),
    });
    // An empty page is ambiguous: only then do we pay for the existence check.
    if (events.length === 0 && !input.afterId && !(await this.queries.findView(input.orderId))) {
      throw new OrderNotFoundError(input.orderId);
    }
    return events;
  }
}
