import { FieldValue } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { randomUUID } from 'crypto';

export const CASES = 'reported_listing_evidence';
export const isClosed = (status: unknown) =>
  status === 'resolved' || status === 'rejected';

export function threeMonthsAfter(date: Date): Date {
  const end = new Date(date);
  end.setUTCMonth(date.getUTCMonth() + 4, 0);
  end.setUTCDate(Math.min(date.getUTCDate(), end.getUTCDate()));
  return end;
}

export function listingDetails(data: FirebaseFirestore.DocumentData) {
  return Object.fromEntries(
    [
      'userId',
      'name',
      'description',
      'price',
      'categoryId',
      'charityId',
      'quality',
      'size',
    ]
      .filter((key) => data[key] !== undefined)
      .map((key) => [key, data[key]]),
  );
}

// Canonicalise before checking ownership or comparing two references to one object.
export function photoPath(
  value: string,
  owner: string,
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
      !owner ||
      !path.startsWith(`products/${owner}/`) ||
      path.split('/').some((p) => !p || p === '.' || p === '..')
    )
      return null;
    return path;
  } catch {
    return null;
  }
}

const privatePath = (id: string, index: number) =>
  `report-evidence/${id}/${index}`;
const missing = (error: unknown) => (error as { code?: number })?.code === 404;
const validImage = /^image\/(jpeg|png|webp|heic|heif|gif|avif)$/i;

export class ListingEvidence {
  constructor(
    private db: FirebaseFirestore.Firestore,
    private storage = () => getStorage().bucket(),
  ) {}

  async image(
    id: string,
    index: number,
    live?: FirebaseFirestore.DocumentData,
  ) {
    const bucket = this.storage();
    const path = live
      ? photoPath(live.product_images[index], live.userId, bucket.name)
      : privatePath(id, index);
    if (!path) return null;
    try {
      const file = bucket.file(path);
      const [meta] = await file.getMetadata();
      if (
        !validImage.test(meta.contentType ?? '') ||
        Number(meta.size) > 10 * 1024 * 1024
      )
        return null;
      const [bytes] = await bucket
        .file(path, { generation: meta.generation })
        .download();
      return { bytes, type: meta.contentType! };
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  // Keep Storage operations outside retryable Firestore transactions. A lease
  // prevents overlapping requests from moving and purging the same files.
  async processMedia(id: string) {
    const ref = this.db.collection(CASES).doc(id);
    const lease = randomUUID();
    const job = await this.db.runTransaction(async (tx) => {
      const data = (await tx.get(ref)).data();
      if (!data?.mediaDue || data.mediaDue.toMillis() > Date.now()) return;
      if (data.discard) {
        const reports = await tx.get(
          this.db.collection('reports').where('targetId', '==', id),
        );
        if (
          data.retentionHold ||
          reports.docs.some(
            (r) =>
              r.get('targetType') === 'product' &&
              (!isClosed(r.get('status')) || r.get('retentionHold')),
          )
        ) {
          tx.update(ref, { mediaDue: new Date(Date.now() + 86400000) });
          return;
        }
      }
      tx.update(ref, { lease, mediaDue: new Date(Date.now() + 300000) });
      return data;
    });
    if (!job) return;
    const bucket = this.storage();
    const discard = job.discard === true && !job.retentionHold;
    const sources: string[] = job.sources ?? [];
    const owner = job.listing?.userId;
    const shared = new Set<string>();
    if (sources.length) {
      const listings = await this.db
        .collection('products')
        .where('userId', '==', owner)
        .select('product_images')
        .get();
      for (const listing of listings.docs) {
        for (const url of listing.get('product_images') ?? []) {
          const path = photoPath(url, owner, bucket.name);
          if (path) shared.add(path);
        }
      }
    }
    for (let i = 0; i < job.imageCount; ++i) {
      const dest = bucket.file(privatePath(id, i));
      const path = sources[i] && photoPath(sources[i], owner, bucket.name);
      if (path) {
        const source = bucket.file(path);
        // A retry must never remove a replacement upload at the same path.
        const saved = await dest.getMetadata().then(
          ([m]) => m,
          (error) => {
            if (!missing(error)) throw error;
          },
        );
        let generation = saved?.metadata?.originalGeneration;
        if (!saved) {
          const meta = await source.getMetadata().then(
            ([m]) => m,
            (error) => {
              if (!missing(error)) throw error;
            },
          );
          if (
            meta &&
            validImage.test(meta.contentType ?? '') &&
            Number(meta.size) <= 10 * 1024 * 1024
          ) {
            generation = String(meta.generation);
            const [bytes] = await bucket.file(path, { generation }).download();
            // A fresh object avoids inheriting Firebase public download tokens.
            await dest.save(bytes, {
              resumable: false,
              preconditionOpts: { ifGenerationMatch: 0 },
              metadata: {
                contentType: meta.contentType,
                cacheControl: 'private, no-store',
                metadata: { originalGeneration: generation },
              },
            });
          }
        }
        if (generation && !shared.has(path)) {
          const current = await source.getMetadata().then(
            ([m]) => m.generation,
            (error) => {
              if (!missing(error)) throw error;
            },
          );
          if (String(current) === String(generation)) {
            await bucket
              .file(path, { generation: String(generation) })
              .delete({
                ifGenerationMatch: String(generation),
                ignoreNotFound: true,
              })
              .catch((error) => {
                if (error.code !== 412) throw error;
              });
          }
        }
      }
      if (discard) await dest.delete({ ignoreNotFound: true });
    }
    const repeat = await this.db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.lease !== lease) return;
      const repeat = !discard && current.discard && !current.retentionHold;
      tx.update(ref, {
        lease: FieldValue.delete(),
        sources: FieldValue.delete(),
        mediaDue: repeat ? new Date() : FieldValue.delete(),
        ...(discard ? { listing: FieldValue.delete(), imageCount: 0 } : {}),
      });
      return repeat;
    });
    if (repeat) await this.processMedia(id);
  }

  async tryMedia(id: string) {
    try {
      await this.processMedia(id);
    } catch {
      // The committed deletion must still succeed. mediaDue remains for retry.
      console.error('Report media processing deferred', { id });
    }
  }

  async runDue(now = new Date()) {
    const cases = this.db.collection(CASES);
    const media = await cases.where('mediaDue', '<=', now).limit(10).get();
    for (const doc of media.docs) await this.tryMedia(doc.id);
    const due = await cases.where('purgeAt', '<=', now).limit(25).get();
    for (const doc of due.docs) {
      const expire = () =>
        this.db.runTransaction(async (tx) => {
          const data = (await tx.get(doc.ref)).data();
          if (!data?.purgeAt || data.purgeAt.toMillis() > now.getTime()) return;
          const live = await tx.get(this.db.collection('products').doc(doc.id));
          const reports = await tx.get(
            this.db.collection('reports').where('targetId', '==', doc.id),
          );
          const related = reports.docs.filter(
            (r) => r.get('targetType') === 'product',
          );
          if (data.mediaDue) return;
          if (
            data.retentionHold ||
            live.get('retentionHold') ||
            related.some(
              (r) => !isClosed(r.get('status')) || r.get('retentionHold'),
            )
          ) {
            tx.update(doc.ref, { purgeAt: new Date(now.getTime() + 86400000) });
            return;
          }
          if (data.imageCount) {
            tx.update(doc.ref, { discard: true, mediaDue: new Date() });
            return true;
          }
          for (const report of related.slice(0, 400)) tx.delete(report.ref);
          if (related.length <= 400) tx.delete(doc.ref);
        });
      if (await expire()) {
        await this.tryMedia(doc.id);
        await expire();
      }
    }
  }
}
