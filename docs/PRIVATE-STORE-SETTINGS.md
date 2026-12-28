# Private Store settings: Wi-Fi containment

Keep the existing Store record for public and previously installed clients. Replacing or denying that parent immediately can break branding, delivery coordinates, and checkout. This phase removes Wi-Fi SSID and password only; payment QR, receipt/legal fields, and staff rules are separate migrations.

## Sequence

1. Use a fresh deployed RTDB rules export and run prepare-private-store-rules.cjs in open-private mode. Only add the protected root. Verify the separate candidate with the local Firebase emulator. Matching outlet owners/managers plus Supreme operators can access it. Public customers, riders, cashiers and other tenant owners cannot.
2. Ship the scoped Admin Settings module after the private root is available. The General form saves Wi-Fi to the private root and updates public keys separately. Remove fake Wi-Fi values from the demo generator and its scheduled function before verifying removal.
3. After checking the updated Admin, use seal-public mode from the actual phase-one rules and release that rules-only change. This rejects any stale Admin attempt to re-add Wi-Fi fields. Older open Settings tabs may need to reload before saving.
4. Run the authorized migration in inventory mode, then apply for existing public Wi-Fi fields. It saves to the private location before clearing the legacy field, does not echo values, and leaves both copies in place for manual reconciliation if two values conflict. Verify the shallow inventory has no legacy fields and the ordering and public pages still open.
5. Treat all old Wi-Fi passwords as potentially disclosed and rotate them on the router. This is not evidence that anyone read them. Never restore a secret to the public Store during rollback.

Use only a rules-only deployment configuration based on the latest live state. Do not deploy the whole working-tree rules or hosting builds.
