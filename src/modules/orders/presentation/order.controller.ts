import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Get,
  Headers,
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
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { getCorrelationId } from '../../../infrastructure/logging/correlation';
import { RATE_LIMITER, type RateLimiter } from '../../../shared/application/rate-limiter';
import { CreateOrderUseCase } from '../application/create-order.use-case';
import { GetOrderUseCase } from '../application/get-order.use-case';
import { ListOrderEventsUseCase } from '../application/list-order-events.use-case';
import { ListOrdersUseCase } from '../application/list-orders.use-case';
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

@ApiTags('orders')
@Controller('orders')
export class OrderController {
  constructor(
    private readonly createOrder: CreateOrderUseCase,
    private readonly getOrder: GetOrderUseCase,
    private readonly listOrders: ListOrdersUseCase,
    private readonly listOrderEvents: ListOrderEventsUseCase,
    @Inject(RATE_LIMITER) private readonly rateLimiter: RateLimiter,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create an order (idempotent)',
    description:
      'Returns as soon as the order is stored; payment and fulfillment run asynchronously. ' +
      'Repeating the same Idempotency-Key and body returns the original order with 200 and ' +
      '`Idempotency-Replayed: true`; the same key with a different body is rejected with 422.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1-128 chars: letters, digits, _ . : -' })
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
      correlationId: getCorrelationId() ?? randomUUID(),
    });

    res.status(result.replayed ? HttpStatus.OK : HttpStatus.CREATED);
    if (result.replayed) res.setHeader('Idempotency-Replayed', 'true');
    return { order: presentOrder(result.order), items: result.items.map(presentItem) };
  }

  @Get()
  @ApiOperation({ summary: 'List orders (filters: customerId, status, created range; keyset pagination)' })
  @ApiOkResponse({ description: '`items` plus `nextCursor` (null on the last page)' })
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

  private async enforceRateLimits(req: Request, res: Response, customerId: string): Promise<void> {
    const byIp = await this.rateLimiter.consume(`orders:ip:${req.ip ?? 'unknown'}`, IP_LIMIT, WINDOW_SECONDS);
    const byCustomer = await this.rateLimiter.consume(
      `orders:customer:${customerId}`,
      CUSTOMER_LIMIT,
      WINDOW_SECONDS,
    );
    const denied = [byIp, byCustomer].find((decision) => !decision.allowed);
    if (denied) {
      res.setHeader('Retry-After', String(denied.retryAfterSeconds));
      throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
