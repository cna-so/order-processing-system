import { Inject, Injectable } from '@nestjs/common';
import { clampLimit, type Page } from '../../../shared/application/pagination';
import {
  PRODUCT_REPOSITORY,
  type ProductRepository,
} from './ports/product.repository';
import type { Product, ProductType } from '../domain/product';

export interface ListProductsInput {
  type?: ProductType;
  activeOnly?: boolean;
  limit?: number;
  cursor?: string;
}

@Injectable()
export class ListProductsUseCase {
  constructor(@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository) {}

  execute(input: ListProductsInput): Promise<Page<Product>> {
    return this.products.list({
      type: input.type,
      activeOnly: input.activeOnly ?? true,
      limit: clampLimit(input.limit),
      cursor: input.cursor,
    });
  }
}
