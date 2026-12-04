import type { TransactionContext } from './transaction-context';

export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

export type IsolationLevel = 'ReadCommitted' | 'RepeatableRead' | 'Serializable';

export interface TransactionOptions {
  /** Defaults to ReadCommitted: correctness comes from conditional UPDATEs and unique constraints. */
  isolation?: IsolationLevel;
  timeoutMs?: number;
}

export interface UnitOfWork {
  run<T>(work: (tx: TransactionContext) => Promise<T>, options?: TransactionOptions): Promise<T>;
}
