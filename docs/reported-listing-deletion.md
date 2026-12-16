# Seller removal of reported listings

An ordinary product report does not block an owner's DELETE request. The existing checks still protect purchases, active reservations, hidden listings and retention holds. An unknown product report status blocks deletion for review.

One Firestore transaction removes the product, closes its open and reviewing product reports and queues likes and photo clean-up. An eligible deletion returns the existing HTTP 200 response with null data. It does not wait for Storage. API report creation and reopening require the product in a transaction. Existing closed decisions and reports about people or charities are unchanged.

## Dashboard and retention

- A seller closure records the product ID, report type, dates, resolved status, fixed reason “Removed by seller” and resolution `removed_by_seller`. It discards the original reason, messages, identities and notes. No listing snapshot or photo copy is created.
- Admin report list and detail return listing state `deleted` for this outcome. Detail includes `removedAt`. Photos return 404. Status and note changes return 409, even from a stale tab. A missing product without that outcome is `unavailable`.
- Existing listings still support authenticated admin photo review. Send `expected.updatedAt` from the last report read when saving. Refresh on conflict.
- Manual product report closure removes the reporter ID and message unless held. Reopening requires an existing product and cancels expiry. Editing a closed report does not extend its deadline.
- Product reports closed by this API are due for deletion after three calendar months in UTC, clamped to the final day of the month. The runner checks the report and listing for holds again and defers held records for a day. Historical closed reports are not migrated.

## Operations

The existing authenticated `POST /api/internal/scheduled-jobs/run` runs general jobs, up to 20 listing clean-ups and up to 100 report expiries independently. Monitor errors, deferred tasks and the oldest due record. Actual removal depends on successful runs and available capacity.

`listing_cleanup/{productId}` holds only a due time and distinct owned object paths. Each pass removes up to 450 likes per task. To detect shared files across different URLs or sellers, a batch with photos reads the image fields of all remaining products once. This costs one read per listing. Reassess as the catalogue grows. Create and edit requests cannot add references to pending photos. The worker skips shared files and newer uploads, uses a generation precondition and retries failures after five minutes. Public originals may still be accessible until clean-up. Bucket recovery settings apply separately.

Before release, verify the development runner authenticates, restrict client access to the queue, check direct Firestore report writers and verify the configured Storage bucket and report filter indexes. Direct writes can bypass API checks. Use disposable development data. Release the backend before the dashboard and preserve pending tasks on rollback.

## Local verification

Run the configured Jest suite and start Firestore and Storage emulators bound to loopback with client access denied. The script uses an isolated demo project. Substitute the local ports as needed. Two deferred tasks in the log are intentional fault injections.

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:18349 FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:19349 node scripts/test-reported-deletion.js
```
