import { DomainError } from '../../../shared/errors/domain-error';

export class PaymentNotFoundError extends DomainError {
  constructor(orderId: string) {
    super('PAYMENT_NOT_FOUND', `No payment exists for order ${orderId}`, 'NOT_FOUND', { orderId });
  }
}
