import { EnvironmentVariables } from './env.validation';

export const APP_CONFIG = Symbol('APP_CONFIG');
export type AppConfig = Readonly<EnvironmentVariables>;
