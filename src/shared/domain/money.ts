import { DomainError } from '../errors/domain-error';

export const MAX_MINOR_UNITS = 9_223_372_036_854_775_807n; // PostgreSQL BIGINT max
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

export class InvalidMoneyError extends DomainError {
  constructor(message: string) {
    super('INVALID_MONEY', message, 'VALIDATION');
  }
}

export class CurrencyMismatchError extends DomainError {
  constructor(left: string, right: string) {
    super('CURRENCY_MISMATCH', `Cannot combine ${left} and ${right}`, 'UNPROCESSABLE', {
      left,
      right,
    });
  }
}

export class AmountOverflowError extends DomainError {
  constructor() {
    super('AMOUNT_OVERFLOW', 'Monetary amount exceeds the supported range', 'UNPROCESSABLE');
  }
}

/** Non-negative amount in minor units (e.g. cents). Never uses floating point. */
export class Money {
  private constructor(
    readonly amountMinor: bigint,
    readonly currency: string,
  ) {}

  static of(amountMinor: bigint, currency: string): Money {
    if (typeof amountMinor !== 'bigint') {
      throw new InvalidMoneyError('Amount must be a bigint of minor units');
    }
    if (!CURRENCY_PATTERN.test(currency)) {
      throw new InvalidMoneyError(`Invalid currency code: ${currency}`);
    }
    if (amountMinor < 0n) {
      throw new InvalidMoneyError('Amount must not be negative');
    }
    if (amountMinor > MAX_MINOR_UNITS) {
      throw new AmountOverflowError();
    }
    return new Money(amountMinor, currency);
  }

  static zero(currency: string): Money {
    return Money.of(0n, currency);
  }

  add(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.amountMinor + other.amountMinor, this.currency);
  }

  multiply(quantity: number): Money {
    if (!Number.isSafeInteger(quantity) || quantity < 0) {
      throw new InvalidMoneyError('Quantity must be a non-negative integer');
    }
    return Money.of(this.amountMinor * BigInt(quantity), this.currency);
  }

  equals(other: Money): boolean {
    return this.currency === other.currency && this.amountMinor === other.amountMinor;
  }

  isZero(): boolean {
    return this.amountMinor === 0n;
  }

  toString(): string {
    return `${this.amountMinor.toString()} ${this.currency}`;
  }

  /** Amounts are serialised as strings so JSON never loses precision. */
  toJSON(): { amountMinor: string; currency: string } {
    return { amountMinor: this.amountMinor.toString(), currency: this.currency };
  }

  private assertSameCurrency(other: Money): void {
    if (this.currency !== other.currency) {
      throw new CurrencyMismatchError(this.currency, other.currency);
    }
  }
}
