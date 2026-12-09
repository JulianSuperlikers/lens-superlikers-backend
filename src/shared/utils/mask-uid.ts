/**
 * Masks emails so logs don't expose full participant addresses.
 * "juan.perez@gmail.com" -> "ju***@gmail.com". Non-email uids are returned as-is.
 */
export const maskUid = (uid?: string | null): string | undefined => {
  if (!uid) return undefined;
  const at = uid.indexOf('@');
  if (at < 0) return uid;
  return `${uid.slice(0, Math.min(2, at))}***${uid.slice(at)}`;
};
