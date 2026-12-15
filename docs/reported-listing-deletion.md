# Reported listings

An owner can remove an unsold listing with open reports. The existing DELETE response is unchanged. A sale, active payment, hidden listing or explicit hold still blocks deletion. Firestore removes the product and records a limited snapshot in `reported_listing_evidence/{productId}` atomically. Creation of a product report through the API shares the product transaction lock. Once deleted, the listing cannot receive new reports through this API.

## Admin contract

- List reports as before with `GET /api/admin/reports`. Open a report with `GET /api/admin/reports/{id}`. The response data contains the report and a listing. The listing is null for other targets. Its state is live, hidden, unlisted, sold, deleted or unavailable. Only a documented seller deletion is labelled deleted. The removal date remains available after photo disposal.
- Use the same admin bearer token for `GET /api/admin/reports/{id}/photos/{index}` with a zero-based index below imageCount. The response contains image bytes. Never store them in local storage. Show an unavailable state on 404 and refresh if pending.
- PATCH the status as before. On closing a deleted listing report, set `retainForAppeal: true` only if required and supply a reason in the note. This preserves the snapshot for the whole case. Do not include unnecessary personal information in notes.

## Retention

For product reports closed through this version of the API, remove the reporter ID and free-text message at closure unless held. After the last report closes, remove the deleted listing snapshot and private photos immediately unless held or explicitly needed for an appeal. Reopening pauses expiry but cannot recover discarded data. Record the decision, reason, admin note and identifiers for at most three calendar months from final closure, clamped to the last day of the target UTC month. Repeated edits to closed cases do not extend the deadline.

The existing authenticated scheduled jobs endpoint processes due records on each invocation. It checks related reports and holds again before deleting. Cases on hold are checked again the next day. To preserve a case, set retentionHold on the case before closure. Release it only when authorised. The sweep handles up to 10 outstanding media jobs and 25 expiring cases per call. Larger cases remove up to 400 reports per pass. Existing closed records are not migrated. User and charity reports are outside this listing policy.

## Release checks

1. Confirm client access is denied to the case collection and Storage prefix `report-evidence/`, including bucket IAM. Product reports should go through the API. Check for any older direct Firestore writers. Coordinate rules changes separately.
2. Verify the configured bucket and service account with disposable development data. Storage work follows the database commit. Each supported image is written privately without the public download token before removing the matching original generation. Originals still referenced by the seller's other listings are kept. Missing, unsupported or foreign files may be unavailable. Storage failures leave a retry due after five minutes. A public original may remain accessible until transfer succeeds. Review deferred media logs, bucket recovery settings and overdue jobs.
3. Confirm the existing authenticated POST /api/internal/scheduled-jobs/run is invoked at least daily with capacity for the backlog. Deploying this code alone does not create a schedule. Check the privacy notice and agree handling for historical data before release.
4. Deploy backend before the admin dashboard. If rolling back, preserve the runner and private records until pending work has drained. Never restore removed products automatically.

## Local verification

Start Firestore and Storage emulators on loopback with a demo project and client access denied. Use the actual local ports in this command.

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:18349 FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:19349 node scripts/test-reported-deletion.js
```
