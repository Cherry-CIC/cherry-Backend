import { Response } from 'express';

export class ListingSafetyError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ListingSafetyError';
  }
}

export function sendListingSafetyError(res: Response, error: unknown): boolean {
  if (!(error instanceof ListingSafetyError)) return false;
  res.status(error.status).json({
    success: false,
    code: error.code,
    message: error.message,
    error: error.message,
    timestamp: new Date().toISOString(),
  });
  return true;
}

/** Apply only at the API boundary, never before a payment/ownership check. */
export function exposedListing<T extends object>(data: T): T {
  const result = { ...data } as Record<string, unknown>;
  if (result.status === undefined && typeof result.number === 'number') {
    result.status = result.number > 0 ? 'active' : 'sold';
  }
  for (const key of ['hasSales', 'hasBeenEdited']) delete result[key];
  return result as T;
}

export function assertOwner(data: { userId?: unknown }, uid: string): void {
  if (!uid)
    throw new ListingSafetyError(
      401,
      'AUTHENTICATION_REQUIRED',
      'Sign in to change this listing.',
    );
  if (data.userId !== uid)
    throw new ListingSafetyError(
      403,
      'LISTING_NOT_OWNER',
      'You can only change your own listings.',
    );
}

export function assertOwnedProductImages(images: string[], uid: string): void {
  const prefix = `products/${uid}/`;

  for (const image of images) {
    try {
      const url = new URL(image);
      let objectPath: string | undefined;

      if (url.protocol === 'gs:') {
        objectPath = decodeURIComponent(url.pathname.slice(1));
      } else if (url.hostname === 'firebasestorage.googleapis.com') {
        const match = url.pathname.match(/^\/v0\/b\/[^/]+\/o\/(.+)$/);
        if (match) objectPath = decodeURIComponent(match[1]);
      } else if (url.hostname === 'storage.googleapis.com') {
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts.length > 1) {
          objectPath = decodeURIComponent(parts.slice(1).join('/'));
        }
      }

      if (!objectPath || !objectPath.startsWith(prefix)) throw new Error();
    } catch {
      throw new ListingSafetyError(
        400,
        'LISTING_MEDIA_NOT_OWNED',
        'Listing images must belong to the authenticated seller.',
      );
    }
  }
}

export function isModerationHidden(data: Record<string, unknown>): boolean {
  return (
    data.moderationStatus === 'hidden' ||
    [
      'hidden',
      'isHidden',
      'moderationHidden',
      'deleted',
      'isDeleted',
      'removed',
      'isRemoved',
    ].some((k) => data[k] === true) ||
    ['hiddenAt', 'deletedAt', 'removedAt'].some((k) => data[k] != null)
  );
}

// Canonicalise before checking ownership or comparing two references to one object.
export function photoPath(
  value: string,
  owner: string | null,
  bucket: string,
): string | null {
  try {
    const url = new URL(value);
    const parts =
      url.protocol === 'gs:'
        ? [url.hostname, url.pathname.slice(1)]
        : url.hostname === 'firebasestorage.googleapis.com'
          ? url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/)?.slice(1)
          : url.hostname === 'storage.googleapis.com'
            ? url.pathname.match(/^\/([^/]+)\/(.+)$/)?.slice(1)
            : null;
    if (!parts || decodeURIComponent(parts[0]) !== bucket) return null;
    const path = decodeURIComponent(parts[1]);
    if (
      (owner !== null && (!owner || !path.startsWith(`products/${owner}/`))) ||
      !/^products\/[^/]+\/[^/]+$/.test(path) ||
      path.split('/').some((p) => !p || p === '.' || p === '..')
    )
      return null;
    return path;
  } catch {
    return null;
  }
}
