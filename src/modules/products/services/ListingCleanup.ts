import { getStorage } from 'firebase-admin/storage';
import {
  ListingSafetyError,
  photoPath,
} from '../../../shared/utils/listingSafety';
import { isClosed } from '../../reports/model/Report';

export const CLEANUP = 'listing_cleanup';

// Never put a public download token in the retry queue.
export function pathsFor(images: unknown, owner: string | null) {
  if (!Array.isArray(images) || !images.length) return [];
  const bucket = process.env.FIREBASE_STORAGE_BUCKET;
  if (!bucket) throw new Error('Missing listing storage bucket');
  return [
    ...new Set(
      images
        .map((url) => photoPath(url, owner, bucket))
        .filter((p): p is string => !!p),
    ),
  ];
}

// A deletion publishes its pending paths in the same commit that removes the
// listing. New references must not race the worker's shared-photo check.
export async function checkPendingPhotos(
  tx: FirebaseFirestore.Transaction,
  db: FirebaseFirestore.Firestore,
  images: unknown,
  previous?: unknown,
) {
  const existing = new Set(pathsFor(previous, null));
  const paths = pathsFor(images, null).filter((p) => !existing.has(p));
  for (let i = 0; i < paths.length; i += 10) {
    const pending = await tx.get(
      db
        .collection(CLEANUP)
        .where('paths', 'array-contains-any', paths.slice(i, i + 10))
        .limit(1),
    );
    if (!pending.empty)
      throw new ListingSafetyError(
        409,
        'LISTING_MEDIA_PENDING',
        'A photo is being removed. Upload a new copy.',
      );
  }
}

export class ListingCleanup {
  constructor(
    private db: FirebaseFirestore.Firestore,
    private storage = () => getStorage().bucket(),
  ) {}

  async runDue(now = new Date()) {
    const tasks = await this.db
      .collection(CLEANUP)
      .where('due', '<=', now)
      .limit(20)
      .get();
    if (tasks.empty) return;
    // Older listings can reference another seller's file or a different URL
    // for the same object. Project only paths, once per non-empty batch.
    const shared = new Set<string>();
    if (tasks.docs.some((t) => t.get('paths').length)) {
      const products = await this.db
        .collection('products')
        .select('product_images')
        .get();
      for (const product of products.docs) {
        for (const path of pathsFor(product.get('product_images'), null))
          shared.add(path);
      }
    }
    for (const task of tasks.docs) {
      try {
        const likes = await this.db
          .collection('user_likes')
          .where('productId', '==', task.id)
          .limit(450)
          .get();
        const batch = this.db.batch();
        for (const like of likes.docs) batch.delete(like.ref);
        const deferred: string[] = [];
        for (const path of task.get('paths') as string[]) {
          if (shared.has(path)) {
            // The last reference may belong to another seller. Only this
            // owner's task can remove the object once it is no longer shared.
            deferred.push(path);
            continue;
          }
          await this.removeOriginal(path, task.createTime.toMillis());
        }
        if (likes.size < 450 && !deferred.length)
          batch.delete(task.ref, { lastUpdateTime: task.updateTime });
        else
          batch.update(
            task.ref,
            {
              paths: deferred,
              // Drain likes promptly, then recheck shared files once a day.
              due: new Date(
                now.getTime() + (likes.size === 450 ? 300000 : 86400000),
              ),
            },
            { lastUpdateTime: task.updateTime },
          );
        await batch.commit();
      } catch {
        // Leave failures retryable without blocking later work or recreating a completed task.
        await task.ref
          .update(
            { due: new Date(now.getTime() + 300000) },
            { lastUpdateTime: task.updateTime },
          )
          .catch(() =>
            console.error(
              'Listing clean-up retry could not be rescheduled',
              task.id,
            ),
          );
        console.error('Listing clean-up deferred', task.id);
      }
    }
  }

  private async removeOriginal(path: string, cutoff: number) {
    const bucket = this.storage();
    if (bucket.name !== process.env.FIREBASE_STORAGE_BUCKET)
      throw new Error('Storage bucket mismatch');
    try {
      const [meta] = await bucket.file(path).getMetadata();
      const created = Date.parse(meta.timeCreated ?? '');
      if (!Number.isFinite(created) || !meta.generation)
        throw new Error('Missing photo version');
      if (created >= cutoff) return;
      await bucket
        .file(path, { generation: meta.generation })
        .delete({ ifGenerationMatch: meta.generation });
    } catch (error) {
      // Missing objects and generation changes require no further deletion.
      if (![404, 412].includes((error as { code: number }).code)) throw error;
    }
  }

  async expireReports(now = new Date()) {
    const due = await this.db
      .collection('reports')
      .where('purgeAt', '<=', now)
      .limit(100)
      .get();
    for (const doc of due.docs) {
      await this.db.runTransaction(async (tx) => {
        const current = await tx.get(doc.ref);
        const data = current.data();
        if (!data?.purgeAt || data.purgeAt.toMillis() > now.getTime()) return;
        if (
          data.targetType !== 'product' ||
          !isClosed(data.status) ||
          !data.targetId ||
          typeof data.targetId !== 'string' ||
          data.targetId.includes('/')
        )
          return;
        const product = await tx.get(
          this.db.collection('products').doc(data.targetId),
        );
        if (data.retentionHold || product.get('retentionHold')) {
          tx.update(doc.ref, { purgeAt: new Date(now.getTime() + 86400000) });
          return;
        }
        tx.delete(doc.ref);
      });
    }
  }
}
