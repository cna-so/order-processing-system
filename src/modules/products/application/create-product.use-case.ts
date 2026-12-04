import { Inject, Injectable } from '@nestjs/common';
import {
  PRODUCT_REPOSITORY,
  type ProductRepository,
} from './ports/product.repository';
import { newProduct, type NewProductInput, type Product } from '../domain/product';

@Injectable()
export class CreateProductUseCase {
  constructor(@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository) {}

  /** Product and inventory row are created by one nested Prisma write, so they are atomic. */
  execute(input: NewProductInput): Promise<Product> {
    return this.products.create(newProduct(input));
  }
}
