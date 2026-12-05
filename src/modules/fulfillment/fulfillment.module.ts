import { Module } from '@nestjs/common';
import { ItemFulfillmentService } from './application/item-fulfillment.service';
import { ITEM_PROCESSORS } from './application/ports/item-processor';
import { DigitalItemProcessor } from './application/processors/digital-item.processor';
import { PhysicalItemProcessor } from './application/processors/physical-item.processor';
import { SubscriptionItemProcessor } from './application/processors/subscription-item.processor';
import { StartFulfillmentUseCase } from './application/start-fulfillment.use-case';
import { FulfillmentConsumers } from './infrastructure/fulfillment-consumers';
import { LeaseReaper } from './infrastructure/lease-reaper';

@Module({
  providers: [
    DigitalItemProcessor,
    SubscriptionItemProcessor,
    PhysicalItemProcessor,
    {
      provide: ITEM_PROCESSORS,
      inject: [DigitalItemProcessor, SubscriptionItemProcessor, PhysicalItemProcessor],
      useFactory: (
        digital: DigitalItemProcessor,
        subscription: SubscriptionItemProcessor,
        physical: PhysicalItemProcessor,
      ) => [digital, subscription, physical],
    },
    StartFulfillmentUseCase,
    ItemFulfillmentService,
    FulfillmentConsumers,
    LeaseReaper,
  ],
})
export class FulfillmentModule {}
