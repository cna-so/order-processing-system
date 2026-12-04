import { Inject, Injectable } from '@nestjs/common';
import {
  PRODUCT_REPOSITORY,
  type ProductRepository,
} from './ports/product.repository';
import type { Product } from '../domain/product';
import { ProductResourceNotFoundError } from '../domain/product.errors';

@Injectable()
export class GetProductUseCase {
  constructor(@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository) {}

  async execute(id: string): Promise<Product> {
    const product = await this.products.findById(id);
    if (!product) throw new ProductResourceNotFoundError(id);
    return product;
  }
}
