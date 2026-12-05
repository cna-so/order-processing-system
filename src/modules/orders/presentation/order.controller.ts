import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { getCorrelationId } from '../../../infrastructure/logging/correlation';
import { RATE_LIMITER, type RateLimiter } from '../../../shared/application/rate-limiter';
import { CancelOrderUseCase } from '../application/cancel-order.use-case';
import { CreateOrderUseCase } from '../application/create-order.use-case';
import { GetOrderUseCase } from '../application/get-order.use-case';
import { ListOrderEventsUseCase } from '../application/list-order-events.use-case';
import { ListOrdersUseCase } from '../application/list-orders.use-case';
import { RetryItemUseCase, RetryOrderUseCase } from '../application/retry.use-cases';
import { CreateOrderDto, ListOrderEventsQueryDto, ListOrdersQueryDto } from './order.dto';
import {
  presentEvent,
  presentItem,
  presentOrder,
  presentOrderView,
  presentSummary,
} from './order.presenter';

const IP_LIMIT = 120;
const CUSTOMER_LIMIT = 30;
const WINDOW_SECONDS = 60;
const correlation = (): string => getCorrelationId() ?? randomUUID();

@ApiTags('orders')
@Controller('orders')
export class OrderController {
  constructor(
    private readonly createOrder: CreateOrderUseCase,
    private readonly getOrder: GetOrderUseCase,
    private readonly listOrders: ListOrdersUseCase,
    private readonly listOrderEvents: ListOrderEventsUseCase,
    private readonly cancelOrder: CancelOrderUseCase,
    private readonly retryOrderUseCase: RetryOrderUseCase,
    private readonly retryItemUseCase: RetryItemUseCase,
    @Inject(RATE_LIMITER) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create an order (idempotent)',
    description:
      'Returns as soon as the order is stored; payment and fulfillment run asynchronously.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: '1-128 chars: letters, digits, _ . : -',
  })
  @ApiResponse({ status: 201, description: 'Order created with status PENDING' })
  @ApiResponse({ status: 200, description: 'Replay of an earlier identical request' })
  @ApiResponse({ status: 429, description: 'Rate limit exceeded (see Retry-After)' })
  async create(
    @Body() dto: CreateOrderDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.enforceRateLimits(req, res, dto.customerId);
    const result = await this.createOrder.execute({
      customerId: dto.customerId,
      lines: dto.items,
      paymentReference: dto.paymentReference,
      idempotencyKey: idempotencyKey ?? '',
      correlationId: correlation(),
    });
    res.status(result.replayed ? HttpStatus.OK : HttpStatus.CREATED);
    if (result.replayed) res.setHeader('Idempotency-Replayed', 'true');
    return { order: presentOrder(result.order), items: result.items.map(presentItem) };
  }

  @Get()
  @ApiOperation({
    summary: 'List orders (filters: customerId, status, created range; keyset pagination)',
  })
  async list(@Query() query: ListOrdersQueryDto) {
    const page = await this.listOrders.execute(query);
    return { items: page.items.map(presentSummary), nextCursor: page.nextCursor };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get an order with items, payment, shipments and entitlements' })
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return presentOrderView(await this.getOrder.execute(id));
  }

  @Get(':id/events')
  @ApiOperation({ summary: 'Order event history, oldest first' })
  async events(@Param('id', ParseUUIDPipe) id: string, @Query() query: ListOrderEventsQueryDto) {
    const events = await this.listOrderEvents.execute({ orderId: id, ...query });
    return { items: events.map(presentEvent) };
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Cancel an order',
    description:
      'PENDING and PAYMENT_FAILED cancel immediately (200). Otherwise cancellation is requested (202): running work finishes, then completed work is compensated and the payment refunded.',
  })
  @ApiResponse({ status: 200, description: 'Order cancelled' })
  @ApiResponse({
    status: 202,
    description: 'Cancellation requested; compensation runs asynchronously',
  })
  @ApiResponse({ status: 409, description: 'Order can no longer be cancelled' })
  async cancel(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const result = await this.cancelOrder.execute({ orderId: id, correlationId: correlation() });
    res.status(result.outcome === 'CANCELLED' ? HttpStatus.OK : HttpStatus.ACCEPTED);
    return { outcome: result.outcome, order: presentOrder(result.order) };
  }

  @Post(':id/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Retry a failed order',
    description:
      'PAYMENT_FAILED: charges again under a new provider reference. FAILED / PARTIALLY_FULFILLED: resets failed items and continues fulfillment.',
  })
  @ApiResponse({ status: 409, description: 'Order is not retryable' })
  async retry(@Param('id', ParseUUIDPipe) id: string) {
    const result = await this.retryOrderUseCase.execute({
      orderId: id,
      correlationId: correlation(),
    });
    return {
      order: presentOrder(result.order),
      retriedItemIds: result.retriedItemIds,
      retriedPayment: result.retriedPayment,
    };
  }

  @Post(':id/items/:itemId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Retry one failed item' })
  @ApiResponse({ status: 404, description: 'Unknown item' })
  @ApiResponse({ status: 409, description: 'Item is not retryable' })
  async retryItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    const result = await this.retryItemUseCase.execute({
      orderId: id,
      itemId,
      correlationId: correlation(),
    });
    return { order: presentOrder(result.order), retriedItemIds: result.retriedItemIds };
  }

  private async enforceRateLimits(req: Request, res: Response, customerId: string): Promise<void> {
    const byIp = await this.rateLimiter.consume(
      `orders:ip:${req.ip ?? 'unknown'}`,
      IP_LIMIT,
      WINDOW_SECONDS,
    );
    const byCustomer = await this.rateLimiter.consume(
      `orders:customer:${customerId}`,
      CUSTOMER_LIMIT,
      WINDOW_SECONDS,
    );
    const denied = [byIp, byCustomer].find((d) => !d.allowed);
    if (denied) {
      res.setHeader('Retry-After', String(denied.retryAfterSeconds));
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
