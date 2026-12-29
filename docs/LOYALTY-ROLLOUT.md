# Loyalty rollout and acceptance checks

## Customer and staff workflows

| Channel | Earn | Redeem |
| --- | --- | --- |
| Customer App delivery and pickup | After the order reaches the eligible completion state | Save a reward in Loyalty and select it at checkout |
| WhatsApp ordering | After the order is fulfilled | Ask for `loyalty`, open the wallet, then select the reward at delivery checkout |
| QR table ordering | After the table bill is paid | Select a saved reward in the bill-request dialog at an enabled pilot outlet. Staff see the resulting amount to collect at settlement |
| Admin and owner | Review outlet balances and activity | Set rules and rewards. Record adjustments with a reason |
| Manager with Loyalty access | Review members, rules, rewards, and channel availability | Settle the table bill through the assigned staff account. Program settings and point adjustments are view-only in the dashboard |

QR table redemption applies a payment tender. The bill's taxable value, GST, and sales total follow the existing settlement. Cash or UPI collections and the reward tender are recorded separately. An enrolled outlet using the new platform billing path cannot start a QR redemption until its mixed-tender accounting is supported. Table redemption requires a deliberate outlet opt-in under `loyalty/config/tableRedeemEnabled`. Keep that off until an isolated outlet completes the full pilot.

The balance is derived from lifetime earnings plus signed staff adjustments, less points already redeemed. Inactivity expiry applies to the spendable balance. Lifetime tier progress is unaffected by redemption or staff adjustments. Old dashboard-only adjustments require reconciliation against the existing adjustment log before backfilling any balances.

## Pilot acceptance

- Test Admin, manager and restricted staff accounts, device binding, guest access and tenant isolation. Confirm legacy RTDB parent grants together with the role guard before authorizing production point writes for lower-privilege roles.
- Place a pickup, delivery, WhatsApp checkout order and QR table order. Check order eligibility, award once, refund reversal and reward restoration.
- Exercise separate table groups, cash, UPI, split payments, a fully covered bill, staff and guest retries, interrupted settlement and repeated voids. Verify receipts and the payments register agree on cash collected and loyalty tender.
- Reconcile mixed loyalty tender with verified checkout billing before enabling the feature on an enrolled outlet. Resolve the operational choice for abandoned reward holds and confirm whether multi-outlet chains will keep balances per outlet or offer chain-wide rewards.
