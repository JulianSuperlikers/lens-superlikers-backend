import { ConsoleLogger, LogLevel } from '@nestjs/common';

/**
 * One JSON line per log with the fields at the top level, so Railway can filter
 * them (e.g. `@documentId:539161741`, `@level:error`, `@event:sale_failed`).
 * When an object is logged, `message` becomes its `event` (its own `message`, if any,
 * moves to `detail`) and the rest of its keys are spread next to it.
 */
export class RailwayLogger extends ConsoleLogger {
  protected printAsJson(
    message: unknown,
    options: { context: string; logLevel: LogLevel; writeStreamType?: 'stdout' | 'stderr'; errorStack?: unknown },
  ): void {
    const isObject = typeof message === 'object' && message !== null && !(message instanceof Error);
    const { message: detail, ...fields } = isObject
      ? (message as Record<string, unknown>)
      : ({} as Record<string, unknown>);

    let text: unknown = message instanceof Error ? message.message : message;
    if (isObject) text = fields.event ?? detail ?? options.context;

    const logObject: Record<string, unknown> = {
      level: options.logLevel === 'log' ? 'info' : options.logLevel,
      timestamp: new Date().toISOString(),
      context: options.context || undefined,
      message: text,
      ...fields,
      ...(isObject && fields.event !== undefined && detail !== undefined ? { detail } : {}),
    };
    if (options.errorStack) logObject.stack = options.errorStack;

    process[options.writeStreamType ?? 'stdout'].write(`${JSON.stringify(logObject)}\n`);
  }
}
