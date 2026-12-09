import { ArgumentsHost, BadRequestException, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import { AllExceptionsFilter } from './all-exceptions.filter';

describe('AllExceptionsFilter', () => {
  const reply = jest.fn();
  const filter = new AllExceptionsFilter({ httpAdapter: { reply } } as unknown as HttpAdapterHost);
  const res = {};

  const hostFor = (req: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    }) as unknown as ArgumentsHost;

  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  it('logs 4xx as warn with ticket id and masked uid, and keeps the response body', () => {
    const req = {
      method: 'POST',
      path: '/api/process_document_by_id',
      query: {},
      body: { uid: 'juan@gmail.com', documentId: 539161741, campaign: 'sz' },
    };

    filter.catch(new BadRequestException('Factura duplicada'), hostFor(req));

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'request_rejected',
        status: 400,
        documentId: 539161741,
        uid: 'ju***@gmail.com',
        campaign: 'sz',
        message: 'Factura duplicada',
      }),
    );
    expect(reply).toHaveBeenCalledWith(
      res,
      { statusCode: 400, message: 'Factura duplicada', error: 'Bad Request' },
      400,
    );
  });

  it('logs unknown errors as error and replies 500', () => {
    const req = { method: 'POST', path: '/api/webhook', query: { campaign: 'sz' }, body: {} };

    filter.catch(new TypeError("Cannot read properties of null (reading 'split')"), hostFor(req));

    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'request_failed', status: 500, campaign: 'sz' }),
      expect.any(String),
    );
    expect(reply).toHaveBeenCalledWith(res, { statusCode: 500, message: 'Internal server error' }, 500);
  });

  it('logs aborted uploads as warn', () => {
    const aborted = Object.assign(new Error('request aborted'), {
      type: 'request.aborted',
      expected: 2206462,
      received: 769625,
    });

    filter.catch(aborted, hostFor({ method: 'POST', path: '/api/process_document', query: {}, body: {} }));

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'request_aborted', expected: 2206462, received: 769625 }),
    );
    expect(error).not.toHaveBeenCalled();
  });
});
