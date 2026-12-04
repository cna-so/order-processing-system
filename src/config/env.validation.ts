import { plainToInstance } from 'class-transformer';
import { IsIn, IsInt, IsString, Max, Min, validateSync } from 'class-validator';

export class EnvironmentVariables {
  @IsIn(['development', 'test', 'production']) NODE_ENV!: string;
  @IsInt() @Min(1) @Max(65535) PORT: number = 3000;
  @IsString() LOG_LEVEL: string = 'info';

  @IsString() DATABASE_URL!: string;
  @IsString() REDIS_URL!: string;
  @IsString() RABBITMQ_URL!: string;

  @IsString() WORKER_ID: string = `${process.env.HOSTNAME ?? 'local'}-${process.pid}`;
  @IsInt() @Min(1) @Max(65535) WORKER_HTTP_PORT: number = 3001;
  @IsInt() @Min(1000) SHUTDOWN_GRACE_MS: number = 20000;
  @IsInt() @Min(5) LEASE_SECONDS: number = 60;
  @IsInt() @Min(50) OUTBOX_POLL_MS: number = 500;
  @IsInt() @Min(1) OUTBOX_BATCH_SIZE: number = 50;
  @IsInt() @Min(1) CONSUMER_PREFETCH: number = 10;
  @IsInt() @Min(1) MAX_DELIVERY_ATTEMPTS: number = 5;
  @IsInt() @Min(1) RATE_LIMIT_PER_MINUTE: number = 120;
  @IsInt() @Min(100) PAYMENT_TIMEOUT_MS: number = 3000;
}

export function validateEnv(raw: Record<string, unknown>): EnvironmentVariables {
  const config = plainToInstance(EnvironmentVariables, raw, {
    enableImplicitConversion: true,
    exposeDefaultValues: true,
  });
  const errors = validateSync(config, { skipMissingProperties: false });
  if (errors.length > 0) {
    throw new Error(`Invalid environment: ${errors.map((e) => e.toString()).join('; ')}`);
  }
  return config;
}
