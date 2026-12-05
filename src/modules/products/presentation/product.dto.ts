import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';
import { PRODUCT_TYPES, type ProductType } from '../domain/product';

export class CreateProductDto {
  @ApiProperty({ example: 'SKU-001', maxLength: 64 })
  @IsString()
  @Length(1, 64)
  sku!: string;

  @ApiProperty({ example: 'Wireless keyboard', maxLength: 200 })
  @IsString()
  @Length(1, 200)
  name!: string;

  @ApiProperty({ enum: PRODUCT_TYPES })
  @IsEnum(PRODUCT_TYPES)
  type!: ProductType;

  @ApiProperty({ example: 1999, description: 'Price in minor units (cents); integer up to 2^53-1' })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  priceMinor!: number;

  @ApiProperty({ example: 'USD', description: 'ISO 4217 code, upper case' })
  @IsString()
  @Length(3, 3)
  currency!: string;

  @ApiPropertyOptional({
    example: 30,
    description: 'Required for SUBSCRIPTION, forbidden otherwise',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  subscriptionDays?: number;

  @ApiPropertyOptional({ type: Object, description: 'Free-form metadata for DIGITAL products' })
  @IsOptional()
  @IsObject()
  digitalMetadata?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 25, description: 'Opening stock; PHYSICAL only (defaults to 0)' })
  @IsOptional()
  @IsInt()
  @Min(0)
  initialStock?: number;
}

export class ListProductsQueryDto {
  @ApiPropertyOptional({ enum: PRODUCT_TYPES })
  @IsOptional()
  @IsEnum(PRODUCT_TYPES)
  type?: ProductType;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  activeOnly?: boolean;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Opaque cursor from a previous page' })
  @IsOptional()
  @IsString()
  cursor?: string;
}
