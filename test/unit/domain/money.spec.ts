import {
  AmountOverflowError,
  CurrencyMismatchError,
  InvalidMoneyError,
  MAX_MINOR_UNITS,
  Money,
} from '../../../src/shared/domain/money';

describe('Money', () => {
  it('adds amounts of the same currency exactly', () => {
    const sum = Money.of(1999n, 'USD').add(Money.of(1n, 'USD'));
    expect(sum.amountMinor).toBe(2000n);
  });

  it('multiplies by an integer quantity without floating point', () => {
    expect(Money.of(999n, 'USD').multiply(3).amountMinor).toBe(2997n);
  });

  it('rejects mixed currencies', () => {
    expect(() => Money.of(1n, 'USD').add(Money.of(1n, 'EUR'))).toThrow(CurrencyMismatchError);
  });

  it('rejects negative amounts and malformed currencies', () => {
    expect(() => Money.of(-1n, 'USD')).toThrow(InvalidMoneyError);
    expect(() => Money.of(1n, 'usd')).toThrow(InvalidMoneyError);
  });

  it('rejects fractional or negative quantities', () => {
    expect(() => Money.of(1n, 'USD').multiply(1.5)).toThrow(InvalidMoneyError);
    expect(() => Money.of(1n, 'USD').multiply(-1)).toThrow(InvalidMoneyError);
  });

  it('detects overflow beyond the BIGINT range', () => {
    expect(() => Money.of(MAX_MINOR_UNITS, 'USD').add(Money.of(1n, 'USD'))).toThrow(
      AmountOverflowError,
    );
  });

  it('serialises amounts as strings', () => {
    expect(Money.of(12345n, 'USD').toJSON()).toEqual({ amountMinor: '12345', currency: 'USD' });
  });
});
