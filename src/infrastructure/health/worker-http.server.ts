import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { MetricsService } from '../logging/metrics.service';
import { HealthService } from './health.service';

/** Minimal HTTP surface for the worker process: liveness, readiness and metrics. */
@Injectable()
export class WorkerHttpServer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WorkerHttpServer.name);
  private server: Server | undefined;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly health: HealthService,
    private readonly metrics: MetricsService,
  ) {}

  onModuleInit(): void {
    this.server = createServer((req, res) => {
      void this.route(req, res);
    });
    this.server.listen(this.config.WORKER_HTTP_PORT, '0.0.0.0', () => {
      this.logger.log(`Worker HTTP listening on ${this.config.WORKER_HTTP_PORT}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    const server = this.server;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  private async route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    try {
      if (path === '/health/live') {
        this.json(res, 200, { status: 'ok' });
      } else if (path === '/health/ready') {
        const report = await this.health.readiness();
        this.json(res, report.status === 'down' ? 503 : 200, report);
      } else if (path === '/metrics') {
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
        res.end(await this.metrics.render());
      } else {
        this.json(res, 404, { error: 'Not found' });
      }
    } catch (error) {
      this.logger.error(`Worker HTTP error: ${String(error)}`);
      this.json(res, 500, { error: 'Internal error' });
    }
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
}
