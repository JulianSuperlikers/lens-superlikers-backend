import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Request } from 'express';

import { maskUid } from '@shared/utils/mask-uid';

interface RequestBody {
  uid?: string;
  documentId?: number | string;
  document?: { id?: number | string } | string;
}

/**
 * Logs every error response (4xx as warn, 5xx as error) with the route, status,
 * message, campaign, uid and ticket id, then replies like Nest's default handler.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptions');

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res: unknown = ctx.getResponse();

    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const raw = isHttp ? exception.getResponse() : { statusCode: status, message: 'Internal server error' };
    const responseBody = typeof raw === 'string' ? { statusCode: status, message: raw } : raw;

    const body = (req.body ?? {}) as RequestBody;
    const documentId =
      body.documentId ?? (typeof body.document === 'object' && body.document ? body.document.id : undefined);

    const entry = {
      method: req.method,
      path: req.path,
      status,
      campaign: req.query?.campaign ?? (req.body as { campaign?: string } | undefined)?.campaign,
      uid: maskUid(body.uid),
      documentId,
      message: isHttp ? (responseBody as { message?: unknown }).message : (exception as Error)?.message,
    };

    // Client closed the connection mid-upload (body-parser "request aborted"): not a server bug.
    if ((exception as { type?: string })?.type === 'request.aborted') {
      const { expected, received } = exception as { expected?: number; received?: number };
      this.logger.warn({ ...entry, event: 'request_aborted', expected, received });
    } else if (status >= 500) {
      this.logger.error({ ...entry, event: 'request_failed' }, (exception as Error)?.stack);
    } else {
      this.logger.warn({ ...entry, event: 'request_rejected' });
    }

    httpAdapter.reply(res, responseBody, status);
  }
}
