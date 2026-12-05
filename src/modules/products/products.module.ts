import { Module } from '@nestjs/common';
import { CreateProductUseCase } from './application/create-product.use-case';
import { GetProductStockUseCase } from './application/get-product-stock.use-case';
import { GetProductUseCase } from './application/get-product.use-case';
import { ListProductsUseCase } from './application/list-products.use-case';
import { ProductCache } from './infrastructure/product-cache';
import { ProductController } from './presentation/product.controller';

@Module({
  controllers: [ProductController],
  providers: [
    CreateProductUseCase,
    GetProductUseCase,
    GetProductStockUseCase,
    ListProductsUseCase,
    ProductCache,
  ],
  exports: [ProductCache],
})
export class ProductsModule {}
