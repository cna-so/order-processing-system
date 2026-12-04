import { Module } from '@nestjs/common';
import { ProductsModule } from '../products/products.module';
import { CreateOrderUseCase } from './application/create-order.use-case';
import { GetOrderUseCase } from './application/get-order.use-case';
import { ListOrderEventsUseCase } from './application/list-order-events.use-case';
import { ListOrdersUseCase } from './application/list-orders.use-case';
import { OrderController } from './presentation/order.controller';

@Module({
  imports: [ProductsModule],
  controllers: [OrderController],
  providers: [CreateOrderUseCase, GetOrderUseCase, ListOrdersUseCase, ListOrderEventsUseCase],
})
export class OrdersModule {}
