import { BadRequestException, Logger } from '@nestjs/common';
import axios, { AxiosError } from 'axios';

import { ValidationError } from './validation-error';
import { maskUid } from './mask-uid';

const logger = new Logger('ExternalApi');

const truncate = (value: unknown, max = 500) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}…` : value;
};

/**
 * Pulls the ticket id / uid out of an outgoing request without logging the body
 * (it carries API keys and base64 images).
 */
const getRequestContext = (err: AxiosError) => {
  const url = err.config?.url ?? '';
  const documentId = /\/documents\/(\d+)/.exec(url)?.[1];

  let ref: string | undefined;
  let uid: string | undefined;
  try {
    const data: unknown = typeof err.config?.data === 'string' ? JSON.parse(err.config.data) : err.config?.data;
    if (data && typeof data === 'object') {
      ref = (data as { ref?: string }).ref;
      uid = (data as { distinct_id?: string }).distinct_id;
    }
  } catch {
    // body was not JSON; nothing to extract
  }

  return { url: url.split('?')[0], documentId: documentId ?? ref, uid: maskUid(uid) };
};

export const handleHttpError = (err: unknown) => {
  if (axios.isAxiosError<{ message: string }>(err)) {
    const errorMessage = err.response?.data?.message || err.message;

    logger.error({
      event: 'external_api_error',
      method: err.config?.method?.toUpperCase(),
      ...getRequestContext(err),
      status: err.response?.status,
      code: err.code,
      message: errorMessage,
      response: truncate(err.response?.data),
    });

    throw new BadRequestException(errorMessage);
  } else if (err instanceof ValidationError) {
    throw new BadRequestException(err.message);
  } else {
    throw err;
  }
};
