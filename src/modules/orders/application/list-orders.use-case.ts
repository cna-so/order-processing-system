import { Inject, Injectable } from '@nestjs/common';
import { clampLimit, type Page } from '../../../shared/application/pagination';
import {
  ORDER_QUERY_REPOSITORY,
  type OrderQueryRepository,
  type OrderSummary,
} from './ports/order-query.repository';
import type { OrderStatus } from '../domain/order-status';

export interface ListOrdersInput {
  customerId?: string;
  status?: OrderStatus;
  createdFrom?: string;
  createdTo?: string;
  limit?: number;
  cursor?: string;
}

@Injectable()
export class ListOrdersUseCase {
  constructor(@Inject(ORDER_QUERY_REPOSITORY) private readonly queries: OrderQueryRepository) {}

  execute(input: ListOrdersInput): Promise<Page<OrderSummary>> {
    return this.queries.list({
      customerId: input.customerId,
      status: input.status,
      createdFrom: input.createdFrom ? new Date(input.createdFrom) : undefined,
      createdTo: input.createdTo ? new Date(input.createdTo) : undefined,
      limit: clampLimit(input.limit),
      cursor: input.cursor,
    });
  }
}
