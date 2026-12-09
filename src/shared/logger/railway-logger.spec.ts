import { RailwayLogger } from './railway-logger';

describe('RailwayLogger (json)', () => {
  let write: jest.SpyInstance;
  let writeErr: jest.SpyInstance;
  const logger = new RailwayLogger('Test', { json: true });

  const lastLine = (spy: jest.SpyInstance) =>
    JSON.parse(String((spy.mock.calls.at(-1) as unknown[])[0])) as Record<string, unknown>;

  beforeEach(() => {
    write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    writeErr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => jest.restoreAllMocks());

  it('puts object fields at the top level and uses event as message', () => {
    logger.log({ event: 'sale_registered', documentId: 539161741, points: 3144 });

    expect(lastLine(write)).toEqual(
      expect.objectContaining({
        level: 'info',
        context: 'Test',
        message: 'sale_registered',
        event: 'sale_registered',
        documentId: 539161741,
        points: 3144,
      }),
    );
  });

  it('moves the original message to detail and writes errors to stderr', () => {
    logger.error({ event: 'sale_failed', documentId: 1, message: 'Request failed with status code 404' });

    expect(lastLine(writeErr)).toEqual(
      expect.objectContaining({
        level: 'error',
        message: 'sale_failed',
        detail: 'Request failed with status code 404',
      }),
    );
  });

  it('keeps plain string messages', () => {
    logger.log('Nest application successfully started');

    expect(lastLine(write)).toEqual(expect.objectContaining({ message: 'Nest application successfully started' }));
  });
});
