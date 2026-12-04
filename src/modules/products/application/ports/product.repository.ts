import type { Page } from '../../../../shared/application/pagination';
import type { NewProduct, Product, ProductType } from '../../domain/product';

export const PRODUCT_REPOSITORY = Symbol('PRODUCT_REPOSITORY');

export interface ProductListQuery {
  type?: ProductType;
  activeOnly: boolean;
  limit: number;
  cursor?: string;
}

export interface ProductRepository {
  /** Creates the product (and its inventory row for PHYSICAL). Throws DuplicateSkuError. */
  create(product: NewProduct): Promise<Product>;
  findById(id: string): Promise<Product | null>;
  findByIds(ids: readonly string[]): Promise<Product[]>;
  list(query: ProductListQuery): Promise<Page<Product>>;
}
