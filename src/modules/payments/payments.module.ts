import { Module } from '@nestjs/common';
import { PAYMENT_GATEWAY } from './application/ports/payment-gateway';
import { PaymentProcessor } from './application/payment-processor';
import { PaymentConsumers } from './infrastructure/payment-consumers';
import { PaymentReconciliationSweeper } from './infrastructure/payment-reconciliation-sweeper';
import { SimulatedPaymentGateway } from './infrastructure/simulated-payment-gateway';

/** Worker-side payment processing. The API process never charges anything. */
@Module({
  providers: [
    PaymentProcessor,
    SimulatedPaymentGateway,
    { provide: PAYMENT_GATEWAY, useExisting: SimulatedPaymentGateway },
    PaymentConsumers,
    PaymentReconciliationSweeper,
  ],
  exports: [PaymentProcessor],
})
export class PaymentsModule {}
