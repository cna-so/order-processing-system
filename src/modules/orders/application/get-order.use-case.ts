import { Inject, Injectable } from '@nestjs/common';
import {
  ORDER_QUERY_REPOSITORY,
  type OrderQueryRepository,
  type OrderView,
} from './ports/order-query.repository';
import { OrderNotFoundError } from '../domain/order.errors';

@Injectable()
export class GetOrderUseCase {
  constructor(@Inject(ORDER_QUERY_REPOSITORY) private readonly queries: OrderQueryRepository) {}

  async execute(orderId: string): Promise<OrderView> {
    const view = await this.queries.findView(orderId);
    if (!view) throw new OrderNotFoundError(orderId);
    return view;
  }
}
