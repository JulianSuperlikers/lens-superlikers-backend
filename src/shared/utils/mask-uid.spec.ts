import { maskUid } from './mask-uid';

describe('maskUid', () => {
  it('masks emails', () => {
    expect(maskUid('juan.perez@gmail.com')).toBe('ju***@gmail.com');
    expect(maskUid('a@x.com')).toBe('a***@x.com');
  });

  it('keeps nicknames', () => {
    expect(maskUid('Eliot3107')).toBe('Eliot3107');
  });

  it('handles empty values', () => {
    expect(maskUid(undefined)).toBeUndefined();
    expect(maskUid(null)).toBeUndefined();
  });
});
