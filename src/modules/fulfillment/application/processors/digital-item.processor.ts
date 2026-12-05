import { Inject, Injectable } from '@nestjs/common';
import { ID_GENERATOR, type IdGenerator } from '../../../../shared/application/id-generator';
import type { TransactionContext } from '../../../../shared/application/transaction-context';
import { ORDER_EVENT_TYPES } from '../../../events/domain/order-event';
import type {
  ItemProcessingContext,
  ItemProcessingEvent,
  ItemProcessor,
} from '../ports/item-processor';

/** DIGITAL: records that access was granted. */
@Injectable()
export class DigitalItemProcessor implements ItemProcessor {
  readonly type = 'DIGITAL' as const;

  constructor(@Inject(ID_GENERATOR) private readonly ids: IdGenerator) {}

  async process(
    tx: TransactionContext,
    { item, customerId }: ItemProcessingContext,
  ): Promise<ItemProcessingEvent[]> {
    const grant = await tx.entitlements.grant({
      orderItemId: item.id,
      customerId,
      productId: item.productId,
      accessKey: this.ids.uuid(),
    });
    return grant.created
      ? [
          {
            type: ORDER_EVENT_TYPES.ENTITLEMENT_GRANTED,
            data: { entitlementId: grant.entitlementId },
          },
        ]
      : [];
  }
}
