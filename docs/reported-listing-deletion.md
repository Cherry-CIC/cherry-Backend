# Removing a reported listing

Confirming Delete removes an eligible listing from products in the same transaction that saves evidence for any unresolved product reports. The app receives the usual success response. Ownership, payment, sales, moderation hiding and explicit retention checks still apply.

## Review and removal

Authorised reviewers can use the report target ID to find `reported_listing_evidence/{targetId}` in Firestore. Keep client reads and writes denied. The document records the listing details and removal time. Photos stay in their original storage locations. The admin report status controls still work. New product reports cannot be submitted through the API after deletion.

Closing one report does not remove evidence for another. Cleanup is manual. Before release, assign responsibility for reviewing retained copies and agree when to remove them. Check all product reports for that ID are resolved or rejected and any further holds have ended. Verify photo ownership and that no other listing references the files before removing the retained photos and evidence document. Preserve the report records.

## Local checks

With a local Firestore emulator running, substitute its port and run
`FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node scripts/test-reported-deletion.js`.
The script uses a demo project and a simulated storage bucket.
