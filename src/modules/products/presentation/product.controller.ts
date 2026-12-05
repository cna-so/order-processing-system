import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CreateProductUseCase } from '../application/create-product.use-case';
import { GetProductUseCase } from '../application/get-product.use-case';
import { ListProductsUseCase } from '../application/list-products.use-case';
import { CreateProductDto, ListProductsQueryDto } from './product.dto';
import { presentProduct } from './product.presenter';

@ApiTags('products')
@Controller('products')
export class ProductController {
  constructor(
    private readonly createProduct: CreateProductUseCase,
    private readonly getProduct: GetProductUseCase,
    private readonly listProducts: ListProductsUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a product (PHYSICAL products also get an inventory row)' })
  @ApiCreatedResponse({ description: 'Product created' })
  async create(@Body() dto: CreateProductDto) {
    const product = await this.createProduct.execute({
      sku: dto.sku,
      name: dto.name,
      type: dto.type,
      priceMinor: BigInt(dto.priceMinor),
      currency: dto.currency,
      subscriptionDays: dto.subscriptionDays ?? null,
      digitalMetadata: dto.digitalMetadata ?? null,
      initialStock: dto.initialStock ?? null,
    });
    return presentProduct(product);
  }

  @Get()
  @ApiOperation({ summary: 'List products with keyset pagination' })
  @ApiOkResponse({ description: '`items` plus `nextCursor` (null on the last page)' })
  async list(@Query() query: ListProductsQueryDto) {
    const page = await this.listProducts.execute(query);
    return { items: page.items.map(presentProduct), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a product' })
  @ApiOkResponse({ description: 'Product' })
  @ApiNotFoundResponse({ description: 'Unknown product' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return presentProduct(await this.getProduct.execute(id));
  }
}
