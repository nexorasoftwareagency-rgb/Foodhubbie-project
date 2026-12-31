// A leading ! advances on the user's own click. Other steps are read at the user's pace.
// No field values or customer data belong in the catalogue.
export const guides = [];
function guide(tab, key, title, script) {
    const steps = script.trim().split('\n').map(line => {
        const [target, label, detail] = line.trim().split('|');
        return { selector: target.replace(/^!/, ''), click: target.startsWith('!'), label, detail };
    });
    guides.push({tab, key, title, steps});
}

guide('dashboard','today','Start your day',`
#priorityOrderList|Check what needs attention|Look for orders waiting for action. Open Orders for the full history when the list is empty.
#ordersTable|Read recent activity|Compare the order time, channel, status and amount. Open a row for details before following up.
#riderStatusList|Check delivery cover|Review available riders before accepting new delivery work. Use Live Tracker for location updates.
#topItemsList|Plan prep|Compare popular items with today’s stock. Use Inventory to check the ingredients you need.`);

guide('settings','store','Store details and opening hours',`
![data-subtab=general]|Open General|Select General in the Settings strip. Check the outlet name at the top before editing.
#settingEntityName|Legal business name|Enter the registered entity name you use on invoices. This can differ from your restaurant brand.
#settingStoreName|Name customers see|Type the restaurant or branch name, for example Garden Café. Check spelling and spacing.
#settingStoreAddress|Add the address|Include building, street, locality, city and postal code. Check it fits on your receipt.
#settingGSTIN|Review tax details|Enter your registered GSTIN if applicable. Check the registration and food licence fields against your own documents.
#settingOpenTime|Opening time|Select the time this outlet starts accepting orders.
#settingCloseTime|Closing time|Choose the end of service. Check AM and PM carefully.
#btnSaveSettings|Save and check|Review the values and click Save Settings once. Wait for confirmation. Reopen General to check the stored details.`);
guide('settings','alerts','Order alerts and approval limits',`
![data-subtab=general]|Open General|Click General. The next steps point to Order Notifications.
#settingAdminPhone|Receive WhatsApp alerts|Enter the number monitored by the team with its country code. The connected bot forwards alerts to this number.
#settingDeliveryBackupCode|Protect deliveries|Only change the private four-digit fallback if authorised. Use it when a customer OTP is unavailable.
#settingDiscCeilingPct|Decide who approves discounts|Enter the largest percentage allowed without manager approval. For example, 10 requires approval above 10%. Zero disables the check.
#settingManagerPin|Keep the PIN private|Set a 4–12 digit manager PIN if needed. Leave it blank to keep the existing one.
#btnSaveSettings|Save the policy|Check the outlet and press Save Settings. Wait for confirmation before testing.
#btnEnableNotif|Allow alerts on this device|Click Enable Alerts if needed and review the browser permission prompt. Repeat on each order device.
#btnTestNotif|Check the sound|Click Test when the team is ready. Confirm this device receives the alert.`);
guide('settings','tax','Tax and service charges',`
![data-subtab=tax-services]|Open Tax & Services|Select the tab and check the current outlet.
#dineinTaxEnabled|Review taxes|Check whether tax should apply before enabling it. Use the rates confirmed for this outlet.
#dineinTaxRates, #btnAddTaxRate|Add applicable rates|Use Add Tax Rate for each component. Check the label, percentage and total for duplicates.
#dineinServiceChargeEnabled|Check service charges|If used, review the charge name and rate. Keep it off when it does not apply.
#btnSaveSettings|Verify the bill|Save, then check a sample POS cart against your expected subtotal, tax and final amount before taking payment.`);
guide('settings','web','Personalise the restaurant website',`
![data-subtab=website]|Open Website|Select Website. If your plan does not include this page, return to the guide and choose a different setup task.
#website-settingStoreName|Confirm the public name|Use the name guests will recognise. Review the address, hours and contact links below it.
#settingWebsiteTheme|Choose a colour combination|Select a theme with legible text and clear order buttons. Compare it with your logo.
#settingWebsiteAbout|Introduce your restaurant|Write a short welcome with your speciality, locality and service options.
#settingWebsiteShowMenu|Check menu visibility|Decide whether guests should see the menu. Review prices and availability before sharing.
#btnSaveSettings|Save the website|Click Save Settings and wait for confirmation. Publication is managed separately.
![data-subtab=general]|Find your public link|Return to General to check publication.
#settingRestaurantWebsiteLink|Check the customer view|If published, copy the link and check it on a phone. If unpublished, request publication first.`);
guide('settings','features','Choose features and audit access',`
![data-subtab=features]|Open Features|Choose the modules used by this outlet. Check the effect of each switch before changing it.
#featureStaffManagementStatus, [data-settings-section=features]|Check staff tools|An administrator can enable Staff Management. Eligible users then open it from People.
#btnSaveSettings|Save any changes|If you edited settings, save and wait for confirmation before moving on.
![data-subtab=security-audit]|Review security|Open Security Audit to review account and PIN warnings.
#btnReRunAudit|Refresh findings|Run the checks again after correcting issues. Review each action before applying it.`);

guide('categories','category','Create a menu category',`
!#btnOpenCatDrawer|Add a category|Click the add button for a group such as Pizzas, Drinks or Desserts. Search existing groups first to avoid duplicates.
#newCatName|Name the group|Type a short customer-facing name, for example Sandwiches. Resolve any duplicate warning.
#newCatOrder|Set the display order|Choose where the group belongs in the menu. Check the adjacent plus and minus controls.
#btnChangeCatPhoto|Add a cover photo|Optional. Choose a clear image representing this group. Check the preview before saving.
#btnAddCatAddonField|Offer extras|Optional. Add extras that apply to this group, with a name and price for each one.
#btnAddCategory|Save the category|Confirm the name and order, then save. Check it appears in Categories. Open Menu to add a dish.`);
guide('menu','bank','Build a starter menu from Menu Bank',`
!#tab-menu .btn-open-menu-bank|Browse the shared menu|Click Menu Bank to copy existing dishes and their categories. This is the quickest way to start a blank menu.
.menubank-search|Find a familiar item|Type a dish such as pizza. Clear the search if the results are empty.
.menubank-cats|Narrow the list|Choose a category or All. Compare similar names and portion sizes.
.menubank-grid|Add dishes to the cart|Click Add on each item you actually sell. Check its starting price. Repeat across categories.
.menubank-box .btn-cart|Check the selection|Click View Cart. Remove unwanted items and check for duplicates already on your menu.
.menubank-box .btn-getmenu|Copy into this outlet|Click Get Menu and check the number in the confirmation. Confirm only when ready. Wait for the copy to finish, then close Menu Bank if still open.
#menuSearch|Verify imported prices|Search for one copied item. Open Edit Dish on its card, check sizes, prices, tax settings if shown and availability, then save any corrections.`);
guide('menu','dish','Create a dish from scratch',`
!#btnAddDishChoice|Click Add Menu|Have your dish name, selling price and photo ready. Create a category first or use the new category option inside the form.
![data-choice=self]|Choose Add by yourself|Select the manual option. Use the separate Menu Bank guide to copy existing items.
#dishCategory|Choose a category|Select the group customers will browse. For a new group, use the adjacent add control, type its name and save it first.
#dishName|Type the dish name|Use a clear name such as Paneer Wrap. Add size choices separately.
#dishVeg|Check the food type|Choose the correct vegetarian or non-vegetarian setting before publishing.
#dishPriceBase|Enter the selling price|Enter just the amount for one portion, for example 120. Verify this is the customer price.
#btnAddSizeField|Add sizes if needed|For multiple portions add a size name and price for each. Skip this for a single portion.
#btnAddAddonField|Add optional extras|Add extras such as cheese and enter each additional charge. Check for extras already inherited from the category.
#btnUpdateDishPhoto|Review the photo|Choose an image you have permission to use. Check the crop, name and portion details.
#saveDishBtn|Save and verify|Click Save Dish when ready. Check the item appears in Menu and verify its price in POS before selling.`);
guide('menu','edit','Find and update a dish',`
#menuSearch|Find a dish|Type part of its name. Check the correct category and portion.
!#menuGrid [data-action=editDish]|Edit the intended item|Click Edit Dish on the matching card. The first result is highlighted as an example.
#dishPriceBase|Review the selling price|Check the base price and each size. Keep unchanged fields as they are.
#saveDishBtn|Save changes|Click Save Dish and check the updated card. Confirm that POS shows the same price.`);
guide('combos','combo','Build and price a combo',`
!#btnAddCombo|Start a combo|Click Add Combo. Make sure the individual dishes already exist.
#cbwName|Name the bundle|Use a name such as Lunch for Two. Choose a photo if available.
!#cbwNext|Choose dishes|Click Next to open the dish picker.
#cbwDishSearch|Build the bundle|Search for each dish and add the correct size and quantity. Check the selected items below.
!#cbwNext|Open pricing|Click Next once all portions are listed.
#cbwDiscountValue, #cbwComboPrice|Set the deal|Choose the pricing method and enter its value. Check the original total against the final combo price.
!#cbwNext|Open availability|Click Next to set dates and limits.
#cbwStartAt|Set availability|Check start and end times, eligibility and redemption limits. Leave optional restrictions empty if unnecessary.
!#cbwNext|Review the offer|Click Next for the final summary.
#cbwReviewCard|Check and publish|Review the dishes, price and validity. Click Publish Combo only when it is ready for guests.`);

const team = (key,title,body) => guide('staff-management', key, title, body);
team('hire','Add a person and set their salary',`
!#btnAddStaff|Click Add staff|Check the correct outlet, then open Add staff. For someone already listed, use the edit guide instead.
#staffName|Enter the staff member’s name|Type their full name as it should appear on attendance and payroll. For example, Asha Kumar.
#staffEmail|Enter their login email|Use an address the employee controls. Check it carefully as sign-in and password reset instructions go here.
#staffRole|Choose their access|Select the least access they need. A cashier can bill. A manager can also see staff pay. Review Roles & Access before assigning privileges.
#staffPayType|Choose monthly or hourly pay|Monthly uses salary for the month. Hourly uses recorded working time. Choose the agreement for this person.
#staffRate|Enter the rate|For a monthly salary of ₹18,000 enter 18000. For ₹90 per hour enter 90. Blank or zero leaves this employee out of payroll.
#staffInitialPassword|Create a temporary password|Use a unique password of at least six characters. Share it privately. Never reuse the owner password.
#staffSubmitBtn|Review and create|Check the name, role, email and rate. Create Account makes a real login and requests a password reset email. Wait for success before continuing.
#smSearch|Verify the team member|Search by name or email. Check the role and active status. Next, assign their weekly shifts.`);
team('access','Check roles and create limited access',`
![data-sm-page=roles]|Open Roles & Access|Click Roles & Access to see which sections each role can use.
#rolesList|Compare permissions|Check the allowed tabs and level. Managers can review roles. Only administrators can modify them. Staff Management is reserved for administrators and managers.
!#btnAddRole|Create a custom role|Administrators can click New Role. Keep the standard roles if they already meet your needs.
#roleName|Name the role|Use a clear job name, for example Kitchen assistant.
#roleLevel|Set the hierarchy|Choose 0 or −1 for a custom role. Keep this below Manager.
#roleTabsList|Choose permitted pages|Select only the pages needed for the job. For a kitchen assistant, review Kitchen Display and Orders first.
#roleSaveBtn|Save and assign|Review the checked pages and save. Return to Team and edit the employee to assign the new role.`);
team('employee','Edit pay, reset access or disable a login',`
![data-sm-page=staff]|Open Team|Return to the staff directory.
#smSearch|Find the right person|Search by email or name. Check the exact login before taking any action.
#staffTableBody|Choose an action|Use Edit for profile and pay changes. Reset PIN replaces the old PIN. Password reset sends email. Disable blocks access and preserves history. Only use these actions when intended.
!#staffTableBody .btn-edit-staff|Edit a profile|For pay changes click Edit on the intended row. You can edit only someone below your own role.
#staffRole|Review permissions|Check the role and any discount limit shown. Role changes can affect the next sign-in.
#staffPayType|Select the pay basis|Confirm monthly salary or hourly pay before entering a rate.
#staffRate|Update pay|Enter the agreed amount. Check any open payroll period before changing the rate.
#staffSubmitBtn|Save the profile|Save Changes and check the employee is still listed. Preview payroll again to verify the new rate.`);
team('shifts','Plan the working week',`
![data-sm-page=shifts]|Open Shifts|Select Shifts to see a weekly grid for your active team.
#shiftWeek|Select a week|Pick the week you are planning. Wait for its grid to load. Save edits before switching weeks.
#shiftGridBody|Find the employee and day|Follow their row to the right day. Use the horizontal scroll on a small screen. Leave days off blank.
[data-shift-field=start]|Set a start time|Click the start field in the correct cell. For a morning shift, enter 09:00. The highlight shows an example field.
[data-shift-field=end]|Set the finish time|Enter 17:00 for a shift ending at 5 pm. Both times are required and the end must be later.
[data-shift-add]|Split a working day|Optional. Use + in the same cell for a second or third shift. Do not overlap the times.
#btnShiftSave|Save the whole week|Check every edited row. Click Save Week and wait for confirmation. A clash warning identifies the employee and day to correct.`);
team('attendance','Clock in, clock out and verify hours',`
![data-sm-page=attendance]|Open Attendance|Check today’s date and confirm who has arrived. Scheduled shifts alone do not create paid hours.
#attTodayList|Clock in on arrival|Find the employee and use Clock In only at their actual start. Confirm a start time appears. Do not clock in just to try the guide.
#btnAttRefresh|Refresh before handover|Use Refresh to see changes from another terminal. Check the person’s name again.
#attTodayList|Clock out at the end|When they actually finish work, select Clock Out on the same row. Check that the row shows Done.
#attHistoryBody|Verify hours|Review the last seven days. Compare start, finish and duration. Check any missing clock-out in payroll preview.`);
team('leave','Request and decide leave',`
![data-sm-page=leave]|Open Leave|Review existing requests first to avoid duplicate dates.
!#btnLeaveAdd|Click Request Leave|Open the request form for an active employee.
#leaveStaff|Choose the employee|Select the correct name. If missing, check their status in Team.
#leaveFrom|First day away|Choose the first date the person will be absent.
#leaveTo|Last day away|Choose the final day, inclusive. For a single day choose the same date twice.
#leavePaid|Paid or unpaid|Check Paid only for paid leave. Approved unpaid days affect monthly salary. Hourly staff are paid for recorded hours.
#btnLeaveSubmit|Record the request|Review the dates and submit. Wait for the request to appear as pending.
#leaveTableBody|Approve or reject|Check the employee, dates and paid status before deciding. Confirm the resulting status and preview payroll again.`);
team('payroll','Preview, close and export payroll',`
![data-sm-page=payroll]|Open Payroll|First check pay rates, attendance and leave. Only active employees with a positive rate appear.
#payPeriodStart|Choose the first pay date|Choose the start of the pay period. Check closed runs below to avoid paying overlapping dates.
#payPeriodEnd|Select the last date|This date is included. Monthly pay is prorated by calendar days. Hourly pay uses clocked minutes.
#payTipPool|Add shared tips|Enter the total pool for all employees, or 0 for none. Tips are split by recorded work time.
!#btnPayPreview|Click Preview|Calculate without closing. If a clock-out is missing, enter the actual time and recalculate. If nobody appears, set pay rates in Team.
#payPreviewBody|Check each line|Review hours, base pay, tips, unpaid leave deductions and net pay. Correct discrepancies before closing.
#btnPayCsv|Export for review|Use CSV to check the figures in a spreadsheet. Store the file privately because it contains salaries.
#btnPayClose|Close only after approval|Close Run records a permanent snapshot for these dates. Confirm only after checking every amount. It does not transfer money.
#payRunsList|Verify the closed run|Check the period, total and employee count. Use CSV beside the saved run for your payroll records.`);
// The journey links to independent lessons. Never concatenate all form steps.
guides.push({tab:'staff-management',key:'staff-cycle',title:'First employee to first payroll',
    chapters:['hire','shifts','attendance','leave','payroll'],steps:guides.find(g=>g.key==='hire').steps});

guide('inventory','stock','Add stock and set a low-stock warning',`
!#btnShowAddInventory|Add an item|Search for the ingredient first. Click Add to create a new stock item.
#invItemName|Name the ingredient|Use a clear name such as Mozzarella.
#invItemUnit|Choose a unit|Choose one unit for purchases and deductions, for example grams.
#invItemStock|Count current stock|Enter the physical amount in that unit. Two kilograms would be 2000 grams.
#invItemThreshold|Set a warning|Enter the amount at which you need to reorder.
#invItemCost|Review cost|Use the unit shown in the form. Check supplier and SKU if used.
#btnSaveInventory|Save and verify|Save once, then find the item in inventory and check its unit, available stock and threshold.`);
guide('tables','tables','Set up a table and print a QR code',`
![data-action=openAddTable]|Create a table|Check the floor layout first. Click Add Table for a new physical table.
#tblNumber|Enter the table number|Match the label used by service staff. Avoid duplicate numbers.
#tblCapacity|Enter seats|Enter the number of guests the table normally seats.
#tableEditorSaveBtn|Save the table|Click Save Table. Check the new tile matches the physical table.
#tableManagementGrid|Open the QR preview|Use the QR control for this table. Verify its number and scan from a phone before printing.
#tableQrPrintBtn|Print the correct code|Print only after the scan opens this outlet and the right table. For multiple tables use bulk print from the floor view.`);
guide('walkin','sale','Ring up a POS sale',`
#walkinDishSearch|Find a dish|Choose the correct order type. Search by name or use a category. Make sure the current outlet is correct.
#walkinDishGrid|Add the ordered item|Click its card, choose size, extras and quantity, then confirm the selection.
#walkinCartItems|Check the cart|Open the cart on a phone. Verify quantities and remove any mistakes before billing.
#walkinOffersBtn|Apply eligible offers|Optional. Check a coupon or discount and get approval if the limit is exceeded.
#walkinCustName|Customer details|Enter the customer name and phone only when needed for this sale. For dine-in, verify the table.
[data-action=selectWalkinPayment]|Choose payment|Select the actual payment method. Verify receipt of funds before recording a payment.
#walkinTotal|Read back the total|Check tax, discounts and the final amount against the customer’s order.
#walkinSubmitBtn|Finish the sale|This records a real order. Submit only when ready. Check the order number and receipt before serving.`);
guide('orders','orders','Find an order and track fulfilment',`
#orderFrom|Choose a start date|Set the earliest date to include in the order list.
#orderTo|Set the end date|Include the day the order was placed, even if delivery happened later.
#orderSearch|Search for the order|Type its order number or the customer details supported by the search box.
#ordersTableFull|Review the matching row|Check the outlet, amount and channel. Open the matching row to review items, payment and delivery. Change status only after the corresponding work is complete.`);
guide('live','kitchen','Run the kitchen queue',`
!#tab-live [data-kds-view=new]|Review new tickets|Choose New. Check the items and notes. Confirm a ticket only when the kitchen accepts it.
!#tab-live [data-kds-view=preparing]|Track preparation|Select Preparing. Check elapsed time and portions before marking a dish Ready.
!#tab-live [data-kds-view=ready]|Coordinate handover|Choose Ready. Mark dine-in orders served after handover. Open delivery orders to check dispatch.
!#tab-live [data-kds-view=all]|Return to all orders|Click All to see the active queue across channels.
#tab-live .kds-review, #tab-live [data-kds-view=all]|Check earlier tickets|Tickets with no activity for 12 hours or missing times appear under Earlier tickets when present. Open table sessions can stay active. Verify old tickets in Orders before changing them.`);

guide('riders','rider','Create a rider login',`
![data-action=showAddRiderModal]|Add a rider|Search existing riders first. Click Add Rider for a new team member.
#riderName|Enter the rider’s name|Use the name dispatch staff recognise.
#riderPhone|Add their contact number|Verify the number directly with the rider.
#riderEmail|Set the login address|Use an email controlled by the rider. Check spelling before creating the account.
#riderPass|Prepare sign-in|Use a unique temporary password. Share access privately with this rider.
#saveRiderBtn|Create and check|Review all required fields, then save. Confirm the rider can sign in and appears in the correct outlet.`);
guide('liveTracker','track','Locate a rider',`
#trackerStats|Check coverage|Review the online count and last update before relying on a location.
#trackerSidebar, #btnToggleTrackerSidebar, #trackerMobileChips|Choose a rider|Open the rider list and select an online rider. Offline locations can be outdated.
#adminLiveMap|Check the map|Review the marker and update time. If the map is empty, check the rider’s connection and location permission.`);
guide('riderAnalytics','settle','Review a rider settlement',`
#riderSelectAnalytics|Select a rider|Verify the rider identity before reviewing cash and earnings.
#riderReportFrom|Start date|Use the first day after the previous settlement.
#riderReportTo|End date|Include only the days being reconciled.
!#btnGenerateRiderReport|Generate report|Click Generate to load the selected period.
#riderAnalyticsTableBody|Check deliveries|Compare completed deliveries, earnings and cash due with the rider’s records.
#btnSettleRiderAnalytics|Record settlement|Only settle once cash and earnings agree. Review any confirmation before proceeding.`);
guide('reports','report','Generate and export a report',`
![data-analytics-tab=runner]|Choose Reports|Open the report builder within Analytics.
#rrGroups|Select a group|Choose the topic, such as Sales or Customers. Available groups depend on your role.
#rrReportList|Choose a report|Select the report that answers your question. Check the column descriptions.
#rrFrom|Start date|Enter the first date to include.
#rrTo|End date|Choose the last date, on or after the start.
!#btnRrGenerate|Generate|Click Generate and wait for the results. Check dates if no records appear.
#rrResultCard|Read and export|Review the totals. Use CSV for data, Excel for a formatted sheet or Print for a PDF. Keep exports private.`);
guide('customers','customers','Look up a customer',`
#customerSearch|Find the guest|Use the name or phone supplied by the customer. Check similar names before continuing.
#custFilters, #custListBar|Narrow the results|Review active filters. Clear unnecessary filters if a customer is missing.
#customerDataTable|Open the profile|Choose the matching row and review the available order history. Check consent before any promotional contact.`);
guide('customer-app','app','Configure the customer app',`
!#caSubTabSettings|Open app settings|Select Settings inside Customer APP.
#caSettingStoreName|Check the name|Review the customer-facing name, address and telephone.
#caSettingWelcomeMessage|Welcome guests|Use a short greeting and useful ordering instructions.
#caSettingThemeColor|Match the brand|Choose a legible colour. Check your logo and contact links.
#caSettingMinOrder|Review ordering rules|Confirm delivery, pickup and dine-in options, minimum amount and fees. Save changes in this section.
!#caSubTabOverview|Return to Overview|Check readiness before sharing.
#caOvAppLink|Check the public link|Open the app on a phone and check the menu, prices and service options before distributing the link.`);
guide('customer-app','push','Prepare a customer notification',`
!#caSubTabNotification|Open notifications|Choose the notification section in Customer APP.
#pushNotifTitle|Write a title|Keep it short and accurate. Check the audience before proceeding.
#pushNotifBody|Write the message|Include the relevant dates and conditions. Avoid customer details.
#pushNotifTestMode|Check test mode|Use test mode first and verify the intended device. A normal send may reach real customers.
#btnSendPushNotif|Review before sending|Check the audience, test setting and message. Only send when authorised. Delivered alerts cannot be recalled.`);
guide('loyalty','loyal','Set up rewards and earning rules',`
!#lyd-tab-rules|Open Rules|Use an administrator account to change how points accrue. Managers may have read-only access.
#lyd-rules-form|Define earning|Review the spend required, points earned and redemption limits. Check the example bill and save only after reviewing the result.
!#lyd-tab-rewards|Review rewards|Check existing rewards before creating another one.
#lyd-panel|Set a reward|Choose a clear reward name, cost in points and benefit. Verify guests can realistically earn it.
!#lyd-tab-channels|Check channels|Review where guests earn or redeem points. Confirm the rules for dine-in and delivery separately.
!#lyd-tab-members|Verify a guest balance|Find a member with permission and review the history. Adjust points only to correct a verified discrepancy.`);
guide('discounts','offer','Create a discount or coupon',`
![data-action=newDiscount]|New discount|Click New Discount to open the offer wizard.
#discName|Name the offer|Use a clear name such as Weekday lunch.
#discType|Choose a type|Review automatic versus coupon options and the calculation method.
#discValue|Set the value|Enter the amount or percentage and check the cap. Complete any required category or coupon fields.
!#discStepNext|Open schedule|Click Next after completing the required fields.
#discStartsAt|Set validity|Check the start and end dates. Use days and hours for recurring offers.
!#discStepNext|Open eligibility|Move to limits and conditions.
#discMinSubtotal|Set the minimum|Check the minimum spend, customer limit, total uses and whether discounts can combine.
#discChannel|Choose where it works|Select the correct channel. Check whether the offer should start enabled.
!#discStepNext|Review|Click Next to inspect the summary.
#discStepSave|Save the offer|Confirm value, dates and limits. Save only when ready, then check a qualifying cart before sharing.`);
guide('promotions','campaign','Prepare and test a campaign',`
#promoWaTemplate|Choose a template|Check the WhatsApp connection and approved language. Use an approved template for the campaign.
#promoTemplate|Write the offer|Include the deal, expiry and how to redeem it. Check attached media.
#promoRecipientFilter|Select recipients|Use only customers who opted in. Check the estimated audience and cost.
[data-action=previewPromo]|Preview|Check the final text, images and links before sending anything.
[data-action=sendTestPromo]|Test privately|Use an authorised test number and check delivery. A test sends a real message.
#btnPromoLaunch|Final review|Review audience, schedule and balance again before launching. Skip this action during practice.`);
guide('chat','conversation','Reply to a WhatsApp conversation',`
#chatSearch|Find a conversation|Search by the customer’s name or number.
#chatThreadList|Choose the right chat|Check the contact and the most recent order before opening a thread.
#chatComposerInput|Draft a reply|Confirm the recipient and message. Send only when ready, then check the delivery status.`);
guide('feedback','feedback','Review guest feedback',`
#feedbackTable|Read feedback|Check the date, rating and comments together. An empty list means there are no visible entries.
#feedbackTableBody, #feedbackTable|Plan follow-up|Compare recurring issues, identify the affected service and verify the order before contacting a guest.`);
guide('notifications','inbox','Triage notifications',`
#fullNotificationList|Read the latest alerts|Open the relevant order or page for anything requiring action.
#btnClearAllNotif|Clear with care|Review unresolved alerts before clearing the list. Clearing notifications does not complete the underlying work.`);
guide('payments','payments','Check payment records',`
#payDataTable|Read the payment list|Compare the dates, references and amounts shown for the current outlet.
#payDataTableBody, #payDataTable|Reconcile a payment|Match each entry to its source record. Check the payment status before treating it as settled.`);
guide('costs','plans','Activate your plan after setup',`
#tab-costs|Your five-day setup trial|Use the free five-day trial to configure your restaurant. New QR and Customer App ordering pause at expiry unless Growth is activated. POS and existing order history stay available.
[data-plan-buy=starter]|Starter plan|₹300/month for POS and core restaurant management. QR, Customer App, riders and WhatsApp ordering are not included.
[data-plan-buy=growth]|Growth plan|₹300/month plus 1% on eligible QR and Customer App orders. Initial prepaid usage credit ₹1,000. Pay only once the checkout is available and verify activation.
[data-plan-buy=whatsapp]|WhatsApp add-on|Separate optional activation at 2.5%, using ₹1,500 prepaid credit. It is not included in the trial or base subscription.`);
guide('costs','usage','Reconcile usage and charges',`
#costDateFrom|Start date|Use the beginning of the billing period.
#costDateTo|End date|Use the final date of the statement.
#walletBalance, #costKpiOrders|Review charges|Check usage, payments and the displayed balance. Compare with your receipts.
#walletHistoryBody, #costFeedBody|Trace a difference|Look for the individual charge or credit before contacting support. Keep the date and reference handy.`);
guide('expenses','expense','Record a business expense',`
![data-action=openAddExpense]|Add an expense|Check the receipt has not already been entered.
#expenseAmount|Enter the amount|Enter the total actually paid in the outlet currency.
#expenseCategoryTiles|Choose the category|Pick the closest expense group, for example supplies.
#expenseDate|Check the date|Use the date on the receipt.
#expenseDescription|Describe the purchase|Add the supplier and a useful reference. Check the amount again and save. Verify the new entry and approval status.`);

export const setup = ['store','tax','bank','category','dish','tables','stock','hire','shifts','alerts','sale','orders','kitchen','attendance','leave','payroll','report','plans'];


guide('settings','branch','Set branch reward sharing',`
![data-subtab=branches]|Open Branches|Check the outlet badge. Points and earning rules stay separate by branch.
#branchFields|Review both switches|Choose whether this counter accepts saved rewards and whether other branches can accept yours. Both branches must agree. Check your redemption limits.
#branchSave|Save branch settings|Use this section’s Save branch settings button. Confirm the new status before telling staff.`);
guide('settings','loyalty-settings','Review loyalty settings',`
![data-subtab=loyalty]|Open Loyalty in Settings|Check your outlet before changing guest data collection.
#programSettings|Review the member fields|Read the available options. Ask customers for consent before adding personal information. Save any intended changes. Open the Loyalty guide for points and rewards.`);
guide('settings','delivery','Set distance-based delivery fees',`
![data-subtab=delivery-fee]|Choose Delivery Fee|Use the store location as the starting point.
#btnAddFeeSlab|Add a tier|Click Add Tier only if you need another distance band.
#feeSlabsTable|Check distance and fee|Enter the upper distance in kilometres and the fee in rupees. Review every boundary in ascending order.
#btnSaveSettings|Save and check|Save Settings. Verify the displayed fee for an address in each band before accepting orders.`);
guide('settings','receipt','Customise receipts',`
![data-subtab=receipt-dev]|Open Receipt & Dev|Check the outlet before editing the print layout.
[data-settings-section=receipt-dev]|Choose printed details|Review the name, address, registration details and QR options. Keep required information visible.
#sampleReceiptState|Compare bills|Check unpaid, paid and split examples. Test prints omit live QR codes.
#btnTestReceipt|Print a sample|Select Print test receipt and choose the receipt printer. Check the width, long names and totals. This sample creates no sale.
#btnSaveSettings|Save the layout|Save Settings once the sample fits your paper.`);
guide('settings','qr','Add a QR welcome offer',`
![data-subtab=qr-menu-offer]|Choose QR Menu Offer Control|These offers appear on the welcome screen when guests scan a table QR.
#btnAddOffer|Add an offer|Choose Add Offer and fill the requested details. Check the wording against the actual discount rules.
#offersList, #noOffersMsg|Review the list|Check the offer and remove outdated messages before saving.
#btnSaveSettings|Verify as a guest|Save and scan a table QR. Check the welcome screen without placing an order.`);
guide('settings','branding','Add marketing links and guest Wi-Fi',`
![data-subtab=marketing]|Choose Marketing|Only use contact information intended for customers.
#settingWifiName|Guest Wi-Fi|Use the guest network if offered. Never publish credentials for an internal network.
#settingInstagram|Check social links|Use the public restaurant profiles. Check the review link opens the correct branch.
#settingWhatsappNumber|Customer contact|Enter the public business number. Keep internal notification numbers private.
#btnSaveSettings|Save and test|Save Settings. Test the links from a customer device.`);
guide('settings','bot','Choose WhatsApp order images',`
![data-subtab=whatsapp-bot]|Choose WhatsApp Bot & Promos|Review images used at each order status. This screen does not connect a WhatsApp account.
[data-settings-section=whatsapp-bot]|Match images to updates|Choose a relevant image for each status. Check confirmations, ready, dispatch, delivery and feedback separately. Avoid private order details.
#btnSaveSettings|Review and save|Confirm the previews and save. Verify the next authorised test conversation before using a campaign.`);
