import { GetProductStockUseCase } from '../../../src/modules/products/application/get-product-stock.use-case';
import type {
  ProductStock,
  ProductStockReader,
} from '../../../src/modules/products/application/ports/product-stock.reader';

describe('GetProductStockUseCase', () => {
  function setup(rows: Record<string, ProductStock>) {
    const findByProductIds = jest.fn(
      async (ids: readonly string[]) =>
        new Map<string, ProductStock>(Object.entries(rows).filter(([id]) => ids.includes(id))),
    );
    const reader: ProductStockReader = { findByProductIds };
    return { useCase: new GetProductStockUseCase(reader), findByProductIds };
  }

  it('asks only for PHYSICAL products', async () => {
    const { useCase, findByProductIds } = setup({});
    await useCase.execute([
      { id: 'digital', type: 'DIGITAL' },
      { id: 'physical', type: 'PHYSICAL' },
      { id: 'subscription', type: 'SUBSCRIPTION' },
    ]);
    expect(findByProductIds).toHaveBeenCalledTimes(1);
    expect(findByProductIds).toHaveBeenCalledWith(['physical']);
  });

  it('returns stock keyed by product id', async () => {
    const { useCase } = setup({
      a: { onHand: 10, reserved: 4, available: 6 },
      b: { onHand: 0, reserved: 0, available: 0 },
    });
    const stock = await useCase.execute([
      { id: 'a', type: 'PHYSICAL' },
      { id: 'b', type: 'PHYSICAL' },
    ]);
    expect(stock.get('a')).toEqual({ onHand: 10, reserved: 4, available: 6 });
    expect(stock.get('b')?.available).toBe(0);
  });

  it('returns nothing when no product is physical', async () => {
    const { useCase } = setup({ x: { onHand: 1, reserved: 0, available: 1 } });
    const stock = await useCase.execute([{ id: 'x', type: 'DIGITAL' }]);
    expect(stock.size).toBe(0);
  });
});
