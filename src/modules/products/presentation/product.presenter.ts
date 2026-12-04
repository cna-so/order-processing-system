import type { Money } from '../../../shared/domain/money';
import type { Product } from '../domain/product';

export function presentMoney(money: Money): { amountMinor: string; currency: string } {
  return { amountMinor: money.amountMinor.toString(), currency: money.currency };
}

export function presentProduct(product: Product) {
  return {
    id: product.id,
    sku: product.sku,
    name: product.name,
    type: product.type,
    price: presentMoney(product.price),
    subscriptionDays: product.subscriptionDays,
    digitalMetadata: product.digitalMetadata,
    active: product.active,
    createdAt: product.createdAt,
  };
}
