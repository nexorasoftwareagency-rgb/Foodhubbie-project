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

## Owner decisions and operations

Settings > Loyalty manages earning, tier thresholds, redemption, expiry and occasions. Owners and admins edit. Managers with access review rules. Existing outlets with no plan record retain legacy access. A managed plan must be Growth. Keep all optional rewards disabled until the owner explicitly enables them. Birthday and anniversary bonuses are spendable adjustments on a qualifying sale and do not change tier progress. Use India time, record consent and month/day only. Members can request removal. In-wallet reminders do not send paid messages.

The branch register records new counter reservations without phones or codes. Export each page separately. Check the status before summing amounts. Recheck only reconciles against an existing matching sale. For missing sales, mismatches or a prepared table hold, confirm offline queue, receipt, actual collection and refund status before any manual intervention. Never take a second payment as a recovery action.

The outstanding points export is a face-value snapshot of counted members. It excludes saved codes and is not an accounting provision. Recent wallet CSV is limited to the latest 50 displayed items. No automatic chain-wide pool or settlement transfers are enabled.

## Release sequence

1. Exercise owner and manager access including inherited RTDB grants and deletion paths. Test program settings, legacy clients, inactive and downgraded outlets, refunds after a plan change and device transfer.
2. Stage database rules, APIs, close/status/payment triggers and redemption worker together on a private outlet. Keep the old bot writer off when the cloud relay owns accrual.
3. Pilot with opt-in only. Check cashier collection, cash refunds, completely covered bills, split tables, receipts, GST register, wallet and order reports together.
4. Compare Firebase usage to a baseline at one outlet before rollout. The branch list is fetched only on demand. A balance count uses a read per member. Occasion checks add a date read only when configured. Do not estimate a per-restaurant invoice from request counts alone.
5. Roll back by disabling new reservations first, preserving history and completing outstanding settlements. Verify remaining balances before any writer change.

## Pilot acceptance

- Test Admin, manager and restricted staff accounts, device binding, guest access and tenant isolation. Confirm legacy RTDB parent grants together with the role guard before authorizing production point writes for lower-privilege roles.
- Place a pickup, delivery, WhatsApp checkout order and QR table order. Check order eligibility, award once, refund reversal and reward restoration.
- Exercise separate table groups, cash, UPI, split payments, a fully covered bill, staff and guest retries, interrupted settlement and repeated voids. Verify receipts and the payments register agree on cash collected and loyalty tender.
- Reconcile mixed loyalty tender with verified checkout billing before enabling the feature on an enrolled outlet. Check unprepared reward release after table expiry or cancellation. Review prepared and interrupted payments manually. Confirm whether multi-outlet chains will keep balances per outlet or offer chain-wide rewards.
