# Customer record privacy fix

## Scope

Use a current, authorized export of the deployed Realtime Database rules as the release base. The local repository can contain unrelated changes and is not a release source for this patch.

The overlay removes the broad signed-in customer-record read. Customer apps keep their own device lookup, device-bound reads of existing account data, and scoped coupon reads. It does not add write permissions or change device registration, restaurant staff, website publication, ordering, payments, billing, or Storage.

## Release gates

1. Save the existing rules for release comparison. Generate the candidate with `node tools/prepare-customer-privacy-rules.cjs <live-export> <candidate>`. The script verifies that no unrelated rule changes.
2. Run `tests/rules.emulator.mjs` with the candidate on a local, demo-project RTDB emulator. Run the new-restaurant lifecycle test with the candidate in separate Auth and database emulators.
3. Validate the narrowly staged Database rules with a Firebase dry run. Re-fetch the authorized live rules immediately before release. If they changed, regenerate and retest. Use a config that deploys only Database rules. Re-fetch after release and verify exact structural equality to the tested candidate.

This does not verify ownership of a phone number. The first-device and recovery model remains unchanged and needs its own verified enrollment/intervention design. The earlier review's public Store settings and business-level staff grants are separate work.
