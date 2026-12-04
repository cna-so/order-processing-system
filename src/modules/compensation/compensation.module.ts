import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { CompensationService } from './application/compensation.service';
import { CompensationConsumer } from './infrastructure/compensation-consumer';

@Module({
  imports: [PaymentsModule],
  providers: [CompensationService, CompensationConsumer],
})
export class CompensationModule {}
