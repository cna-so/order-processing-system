export interface SeedProduct {
  id: string;
  sku: string;
  name: string;
  type: 'DIGITAL' | 'SUBSCRIPTION' | 'PHYSICAL';
  priceMinor: bigint;
  currency: string;
  subscriptionDays?: number;
  digitalMetadata?: Record<string, string>;
  stock?: number;
}

/** Fixed IDs so the Postman collection (docs/postman) and tests can reference products directly. */
export const SEED_PRODUCTS: readonly SeedProduct[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    sku: 'EBOOK-DS',
    name: 'Ebook: Distributed Systems Primer',
    type: 'DIGITAL',
    priceMinor: 1999n,
    currency: 'USD',
    digitalMetadata: { format: 'pdf', downloadUrl: 'https://example.invalid/ebook-ds.pdf' },
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    sku: 'COURSE-NEST',
    name: 'Video Course: NestJS Masterclass',
    type: 'DIGITAL',
    priceMinor: 4999n,
    currency: 'USD',
    digitalMetadata: { format: 'video', hours: '12' },
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    sku: 'SUB-PRO-MONTHLY',
    name: 'Pro Plan (30 days)',
    type: 'SUBSCRIPTION',
    priceMinor: 999n,
    currency: 'USD',
    subscriptionDays: 30,
  },
  {
    id: '00000000-0000-4000-8000-000000000004',
    sku: 'SUB-PRO-ANNUAL',
    name: 'Pro Plan (365 days)',
    type: 'SUBSCRIPTION',
    priceMinor: 9999n,
    currency: 'USD',
    subscriptionDays: 365,
  },
  {
    id: '00000000-0000-4000-8000-000000000005',
    sku: 'KEYBOARD-MECH',
    name: 'Mechanical Keyboard',
    type: 'PHYSICAL',
    priceMinor: 12900n,
    currency: 'USD',
    stock: 100,
  },
  {
    id: '00000000-0000-4000-8000-000000000006',
    sku: 'CABLE-USBC',
    name: 'USB-C Cable',
    type: 'PHYSICAL',
    priceMinor: 899n,
    currency: 'USD',
    stock: 500,
  },
  {
    id: '00000000-0000-4000-8000-000000000007',
    sku: 'POSTER-LIMITED',
    name: 'Limited Edition Poster (last units demo)',
    type: 'PHYSICAL',
    priceMinor: 2500n,
    currency: 'USD',
    stock: 3,
  },
  {
    id: '00000000-0000-4000-8000-000000000008',
    sku: 'STICKERS-SOLDOUT',
    name: 'Sold-Out Sticker Pack',
    type: 'PHYSICAL',
    priceMinor: 500n,
    currency: 'USD',
    stock: 0,
  },
];
