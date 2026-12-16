# Seller removal of reported listings

An ordinary product report does not block an owner's DELETE request. The existing checks still protect purchases, active reservations, hidden listings and retention holds. An unknown product report status blocks deletion for review.

One Firestore transaction removes the product, closes its open and reviewing product reports and queues likes and photo clean-up. An eligible deletion returns the existing HTTP 200 response with null data. It does not wait for Storage. API report creation and reopening require the product in a transaction. Existing closed decisions and reports about people or charities are unchanged.

## Dashboard and retention

- A seller closure records the product ID, report type, dates, resolved status, fixed reason “Removed by seller” and resolution `removed_by_seller`. It discards the original reason, messages, identities and notes. No listing snapshot or photo copy is created.
- Admin report list and detail return listing state `deleted` for this outcome. Detail includes `removedAt`. Photos return 404. Status and note changes return 409, even from a stale tab. A missing product without that outcome is `unavailable`.
- Admin photo review accepts unencoded images up to 10 MiB. Encoded images appear as unavailable. Send `expected.updatedAt` from the last report read when saving. Refresh on conflict.
- Manual product report closure removes the reporter ID and message unless held. Reopening requires an existing product and cancels expiry. Changing the decision updates the deciding admin and time. Note-only edits preserve both. Neither extends the original deadline.
- Product reports closed by this API are due for deletion after three calendar months in UTC, clamped to the final day of the month. The runner checks the report and listing for holds again and defers held records for a day. Historical closed reports are not migrated.

## Operations

The authenticated `POST /api/internal/scheduled-jobs/run` runs general jobs, up to 20 listing clean-ups and up to 100 report expiries independently. A failed pass returns HTTP 500. Check `failedPasses` for `general`, `listingCleanup` or `reportExpiry`. The `data` field still contains the general job counts unless that pass failed, when it is null. Individual clean-up retries can still occur on a successful run. Monitor deferred tasks and the oldest due record.

New listings and edits must use photos in the configured bucket under `products/{uid}/`. Nested folders are supported. Stored HTTP links are normalised before checking ownership. New links with dot segments are refused. A percent sign in a gs object name is literal. Admin review and clean-up use the same path checks. Before release, check legacy photo references for unsupported paths or buckets. Never delete another seller's files.

`listing_cleanup/{productId}` holds a due time and distinct owned object paths. Each pass removes up to 450 likes per task. A batch with photos reads the image fields of all remaining products once to detect sharing across URLs and sellers. This costs one read per listing. Reassess as the catalogue grows. The API blocks new references to pending photos. The worker checks file creation time and generation to protect replacements.

Failed tasks and full likes batches are due again after five minutes. Once likes are cleared, the owner's task keeps only shared paths and checks them daily until the last reference goes. Public originals may remain accessible until clean-up. Bucket recovery settings apply separately.

## Release and rollback

1. Check the configured bucket, report indexes and client rules. Deny client access to the queue and check direct report writers, which can bypass API safeguards. Verify the development runner authenticates and processes real test tasks with disposable data.
2. For a staged release, start this backend with `REPORTED_LISTING_DELETION_PAUSED=true`. Drain all earlier revisions and their in-flight writes before enabling the feature or releasing admin #4. Keep this paused revision as the rollback target. The default is `false`.
3. To enable seller removal, set the switch to `false` on the same code. Verify an eligible deletion, a read-only outcome in admin, a rejected stale save and successful clean-up.
4. To roll back, route all traffic to the compatible paused revision. Confirm an open or reviewing report blocks a new deletion with `LISTING_REVIEW_REQUIRED`. Existing seller closures must still return 409 on edits. Verify an unheld manual closure removes the reporter ID and message, sets a three-month deadline and leaves the runner active.
5. Keep pre-#92 revisions out of service. They can overwrite seller decisions and close reports without expiry. If a legacy writer receives traffic, stop those writes and audit affected decisions and deadlines before resuming. Restarting the runner alone cannot reconstruct them.

## Local verification

Run the configured Jest suite and start Firestore and Storage emulators bound to loopback with client access denied. The script uses an isolated demo project. Substitute the local ports as needed. Two deferrals in the log are intentional fault injections. Repeat with `--development` to exercise the service-account configuration using a disposable local key.

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:18349 FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:19349 node scripts/test-reported-deletion.js
```
