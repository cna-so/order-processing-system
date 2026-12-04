import { Global, Module } from '@nestjs/common';
import { APP_CONFIG, AppConfig } from './app-config';
import { validateEnv } from './env.validation';

function loadDotEnv(): void {
  try {
    process.loadEnvFile('.env');
  } catch {
    // No .env file: rely on the real process environment.
  }
}

@Global()
@Module({
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => {
        loadDotEnv();
        return validateEnv(process.env);
      },
    },
  ],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
