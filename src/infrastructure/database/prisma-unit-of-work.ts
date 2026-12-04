import { Prisma, type PrismaClient } from '@prisma/client';
import type { TransactionContext } from '../../shared/application/transaction-context';
import type {
  IsolationLevel,
  TransactionOptions,
  UnitOfWork,
} from '../../shared/application/unit-of-work';
import { createTransactionContext } from './transaction-context.factory';

const ISOLATION: Record<IsolationLevel, Prisma.TransactionIsolationLevel> = {
  ReadCommitted: Prisma.TransactionIsolationLevel.ReadCommitted,
  RepeatableRead: Prisma.TransactionIsolationLevel.RepeatableRead,
  Serializable: Prisma.TransactionIsolationLevel.Serializable,
};

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_WAIT_MS = 5_000;

export class PrismaUnitOfWork implements UnitOfWork {
  constructor(private readonly prisma: PrismaClient) {}

  run<T>(work: (tx: TransactionContext) => Promise<T>, options?: TransactionOptions): Promise<T> {
    return this.prisma.$transaction((tx) => work(createTransactionContext(tx)), {
      isolationLevel: ISOLATION[options?.isolation ?? 'ReadCommitted'],
      timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      maxWait: MAX_WAIT_MS,
    });
  }
}
