# Restaurant operations and status tracking

Owner — FoodHubbie product and engineering · 31 December 2026

Release rule: A completed action can use a short confirmation. An unresolved condition stays visible with its impact and next action. Never auto-reload an active sale or treat a guide review as a business action.

| Priority | Task | Acceptance and evidence |
|---|---|---|
| P0 | Separate bot health and campaign configuration | Offline, unknown, paused and disabled cannot claim successful sending. Check dashboard and Promotions. |
| P0 | Connection loss and recovery | Admin distinguishes network loss from Firebase reconnect. Menu warns against resubmission. Recovery clears after 4 seconds or less. |
| P0 | New order queue | Alert stays past 12 seconds. Viewing, printing or acknowledging clears only that ticket. Status transitions retire it. No automatic confirmation. |
| P0 | Payment uncertainty | Pending verification stays visible with a verification retry. Test with simulated responses only. No charge or provider activation. |
| P1 | Stale tabs | Later leaves Update available. Save work before a manual reload. A legacy tab needs its first reload to receive this behavior. |
| P1 | Staff milestones | Add staff, shifts, attendance, leave and payroll each retain progress. Preserve legacy location and permissions. Check on desktop and phone. |
| P1 | Daily tasks | Reduce setup prompts on established outlets, keep the guide clear of fields, improve staff contrast, shrink signup, keep unsaved changes and low stock visible. |
| P1 | Printing | Show browser print errors until acknowledged or a dialog opens. Hardware health requires printer telemetry. |

## Release checks

- Run the browser checks in tests/order-card.browser.mjs and tests/guided-setup.browser.mjs and the full main CI workflow. The Actions run for the commit records test and hosting results.
- On production, inspect a fresh dashboard, Staff Management and Settings on desktop and phone. Do not write tenant records as part of a visual check.
- Keep actual payment settlement, physical printer availability and WhatsApp delivery separate from UI tests. Recheck these using authorised devices and test transactions when available.
