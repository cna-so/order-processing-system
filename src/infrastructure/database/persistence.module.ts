import { Global, Module } from '@nestjs/common';
import { ORDER_EVENT_REPOSITORY } from '../../modules/events/application/ports/order-event.tokens';
import { PrismaOrderEventRepository } from '../../modules/events/infrastructure/prisma-order-event.repository';
import { ORDER_QUERY_REPOSITORY } from '../../modules/orders/application/ports/order-query.repository';
import { PrismaOrderQueryRepository } from '../../modules/orders/infrastructure/prisma-order-query.repository';
import { PRODUCT_REPOSITORY } from '../../modules/products/application/ports/product.repository';
import { PRODUCT_STOCK_READER } from '../../modules/products/application/ports/product-stock.reader';
import { PrismaProductRepository } from '../../modules/products/infrastructure/prisma-product.repository';
import { PrismaProductStockReader } from '../../modules/products/infrastructure/prisma-product-stock.reader';
import { CLOCK } from '../../shared/application/clock';
import { ID_GENERATOR } from '../../shared/application/id-generator';
import { UNIT_OF_WORK } from '../../shared/application/unit-of-work';
import { SystemClock, UuidGenerator } from '../system/system-clock';
import { PrismaUnitOfWork } from './prisma-unit-of-work';
import { PrismaService } from './prisma.service';

@Global()
@Module({
  providers: [
    {
      provide: UNIT_OF_WORK,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new PrismaUnitOfWork(prisma),
    },
    {
      provide: PRODUCT_REPOSITORY,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new PrismaProductRepository(prisma),
    },
    {
      provide: PRODUCT_STOCK_READER,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new PrismaProductStockReader(prisma),
    },
    {
      provide: ORDER_QUERY_REPOSITORY,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new PrismaOrderQueryRepository(prisma),
    },
    {
      provide: ORDER_EVENT_REPOSITORY,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => new PrismaOrderEventRepository(prisma),
    },
    { provide: CLOCK, useClass: SystemClock },
    { provide: ID_GENERATOR, useClass: UuidGenerator },
  ],
  exports: [
    UNIT_OF_WORK,
    PRODUCT_REPOSITORY,
    PRODUCT_STOCK_READER,
    ORDER_QUERY_REPOSITORY,
    ORDER_EVENT_REPOSITORY,
    CLOCK,
    ID_GENERATOR,
  ],
})
export class PersistenceModule {}
