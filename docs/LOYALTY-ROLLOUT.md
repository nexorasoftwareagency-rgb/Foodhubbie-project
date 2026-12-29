# Loyalty rollout and acceptance checks

## Customer and staff workflows

| Channel | Earn | Redeem |
| --- | --- | --- |
| Customer App delivery and pickup | After the order reaches the eligible completion state | Save a reward in Loyalty and select it at checkout |
| WhatsApp ordering | After the order is fulfilled | Ask for `loyalty`, open the wallet, then select the reward at delivery checkout |
| QR table ordering | After table closure, for paid and completed orders | Select a saved reward in the bill-request dialog at an enabled pilot outlet. Staff see the resulting amount to collect at settlement |
| Admin and owner | Review outlet balances and activity | Set rules and rewards. Record adjustments with a reason |
| Manager with Loyalty access | Review members, rules, rewards, and channel availability | Settle the table bill through the assigned staff account. Program settings and point adjustments are view-only in the dashboard |

QR table redemption applies a payment tender. The bill's taxable value, GST, and sales total follow the existing settlement. Cash or UPI collections and the reward tender are recorded separately. An enrolled outlet using the new platform billing path cannot start a QR redemption until its mixed-tender accounting is supported. Table redemption requires a deliberate outlet opt-in under `loyalty/config/tableRedeemEnabled`. Keep that off until an isolated outlet completes the full pilot.

The balance is derived from lifetime earnings plus signed staff adjustments, less points already redeemed. Inactivity expiry applies to the spendable balance. Lifetime tier progress is unaffected by redemption or staff adjustments. Old dashboard-only adjustments require reconciliation against the existing adjustment log before backfilling any balances.

## Branches and counter sales

Settings > Branches stores separate switches for accepting counter rewards and sharing saved rewards. Both default off. Only an administrator or owner can change them. A participating counter accepts a unique active code and phone match from another opted-in branch of the same business. The receiving outlet applies its own rate and cap. Points, tiers and online checkout remain outlet-specific. No historic balances are merged.

Deploy the table close trigger with the relay and enable the cloud relay before using this flow. Paid split groups wait until the whole session closes. Unprepared holds on terminal sessions can return to active. Review any prepared payment or POS reservation without a corresponding sale before releasing it. Do not turn on counter redemption until receipt and tender reporting have been reconciled.

## Pilot acceptance

- Test Admin, manager and restricted staff accounts, device binding, guest access and tenant isolation. Confirm legacy RTDB parent grants together with the role guard before authorizing production point writes for lower-privilege roles.
- Place a pickup, delivery, WhatsApp checkout order and QR table order. Check order eligibility, award once, refund reversal and reward restoration.
- Exercise separate table groups, cash, UPI, split payments, a fully covered bill, staff and guest retries, interrupted settlement and repeated voids. Verify receipts and the payments register agree on cash collected and loyalty tender.
- Reconcile mixed loyalty tender with verified checkout billing before enabling the feature on an enrolled outlet. Check unprepared reward release after table expiry or cancellation. Review prepared and interrupted payments manually. Confirm whether multi-outlet chains will keep balances per outlet or offer chain-wide rewards.
