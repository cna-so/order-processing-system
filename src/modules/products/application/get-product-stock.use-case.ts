import { Inject, Injectable } from '@nestjs/common';
import type { Product } from '../domain/product';
import {
  PRODUCT_STOCK_READER,
  type ProductStock,
  type ProductStockReader,
} from './ports/product-stock.reader';

@Injectable()
export class GetProductStockUseCase {
  constructor(@Inject(PRODUCT_STOCK_READER) private readonly stock: ProductStockReader) {}

  /** Stock exists only for PHYSICAL products; other types are skipped. One query for the whole page. */
  execute(products: readonly Pick<Product, 'id' | 'type'>[]): Promise<ReadonlyMap<string, ProductStock>> {
    const physicalIds = products.filter((p) => p.type === 'PHYSICAL').map((p) => p.id);
    return this.stock.findByProductIds(physicalIds);
  }
}
