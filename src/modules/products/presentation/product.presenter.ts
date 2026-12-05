import type { Money } from '../../../shared/domain/money';
import type { ProductStock } from '../application/ports/product-stock.reader';
import type { Product } from '../domain/product';

export function presentMoney(money: Money): { amountMinor: string; currency: string } {
  return { amountMinor: money.amountMinor.toString(), currency: money.currency };
}

/** Only PHYSICAL products with an inventory row have stock; everything else is `null`. */
export function presentStock(stock: ProductStock | undefined) {
  return stock
    ? { onHand: stock.onHand, reserved: stock.reserved, available: stock.available }
    : null;
}

export function presentProduct(product: Product, stock?: ProductStock) {
  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    type: product.type,
    price: presentMoney(product.price),
    subscriptionDays: product.subscriptionDays,
    digitalMetadata: product.digitalMetadata,
    stock: presentStock(stock),
    active: product.active,
    createdAt: product.createdAt,
  };
}
