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

export function assertOwnedProductImages(
  images: string[],
  uid: string,
  bucket = process.env.FIREBASE_STORAGE_BUCKET,
): void {
  if (!bucket) throw new Error('Missing listing storage bucket');
  const invalid = images.some((image) => {
    if (!/^(https|gs):\/\//i.test(image)) return true;
    // Reject ambiguous new URLs before URL normalisation can hide dot segments.
    const raw = image.split(/[?#]/, 1)[0];
    if (/^https:/i.test(image) && /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(raw))
      return true;
    return !photoPath(image, uid, bucket);
  });
  if (invalid) {
    throw new ListingSafetyError(
      400,
      'LISTING_MEDIA_NOT_OWNED',
      'Listing images must belong to the authenticated seller.',
    );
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
    if (value.split(/[?#]/, 1)[0].includes('\\')) return null;
    let path: string;
    if (/^gs:\/\//i.test(value)) {
      // gs object names are literal. In particular, %20 and a space differ.
      const object = value.match(/^gs:\/\/([^/]+)\/(.+)$/i);
      if (!object || object[1] !== bucket) return null;
      path = object[2];
    } else {
      // Resolve legacy HTTP dot segments as the original client did, then
      // check the resulting bucket, owner and decoded object segments.
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol)) return null;
      const parts =
        url.hostname === 'firebasestorage.googleapis.com'
          ? url.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/)
          : url.hostname === 'storage.googleapis.com'
            ? url.pathname.match(/^\/([^/]+)\/(.+)$/)
            : null;
      if (!parts || decodeURIComponent(parts[1]) !== bucket) return null;
      path = decodeURIComponent(parts[2]);
    }
    if (
      (owner !== null && (!owner || !path.startsWith(`products/${owner}/`))) ||
      !/^products\/[^/]+\//.test(path) ||
      path.split('/').some((p) => !p || p === '.' || p === '..')
    )
      return null;
    return path;
  } catch {
    return null;
  }
}
