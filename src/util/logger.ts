import pino, { type Logger } from 'pino';

export type { Logger } from 'pino';

export interface LoggerOptions {
  level?: string;
  pretty?: boolean;
  name?: string;
  silent?: boolean;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  if (options.silent) {
    return pino({ enabled: false });
  }

  const transport = options.pretty
    ? {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
      }
    : undefined;

  return pino({
    name: options.name ?? 'blocksmith',
    level: options.level ?? 'info',
    ...(transport ? { transport } : {}),
    base: undefined,
  });
}

export function childLogger(logger: Logger, bindings: Record<string, unknown>): Logger {
  return logger.child(bindings);
}
