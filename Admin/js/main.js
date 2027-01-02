import { previewImage, showToast, showConfirm, logAudit, pruneOldLogs, getISTDateString, debounce } from './utils.js';
import { escapeHtml } from '../../shared/dom/escape.js';
import { state } from './state.js';
import { auth, db, serverTimestamp, ref, push, set } from './firebase.js';
import { switchOutlet, openOutletInNewTab } from './branding.js';
import { canAccessTab, switchTab, toggleSidebar, toggleMobileCart, loadLucide } from './ui.js';
import { initGestures } from './gestures.js';
import { initAuth, userLogout } from './auth.js';
import { initDemoMode } from './demo-mode.js';
import { installPWA, completeSiteRefresh } from './pwa.js';
import { logger } from './utils/logger.js';

// Side-effect imports
import './firebase.js';
import './branding.js';
import '../../shared/app-update.js';

const _modCache = {};
function useMod(name) {
    if (!_modCache[name]) _modCache[name] = import(`./features/${name}.js`);
    return _modCache[name];
}

// Debounced search handlers (200ms) — prevents filter fire on every keystroke
const _debouncedFilterOrders = debounce(async (val) => {
    (await useMod('orders')).filterOrders(val);
}, 200);
const _debouncedFilterMenu = debounce(async (val) => {
    (await useMod('catalog')).filterMenu(val);
}, 200);

document.addEventListener('DOMContentLoaded', async () => {
    logger.info('SYSTEM', '🚀 DOM Content Loaded. Initializing Admin ERP...', { version: '5.2.0', time: new Date().toISOString() });
    console.log(
        '%c FOODHUBBIE %c v5.2.0 %c\n' +
        '%cAll user actions, button clicks, and module activity are logged here.\n' +
        'Use the topbar "terminal" button to open the Activity Log panel,\n' +
        'or inspect with: %c__adminLogger',
        'background:#6366f1;color:#fff;font-weight:700;padding:4px 8px;border-radius:4px 0 0 4px;',
        'background:#1e293b;color:#fff;padding:4px 8px;border-radius:0 4px 4px 0;',
        'color:#94a3b8;',
        'color:#cbd5e1;',
        'color:#8b5cf6;font-family:monospace;'
    );
    initGestures();
    // ponytail: WCAG 2.5.3 — strip title from sidebar li so accessible name matches visible <span> text
    document.querySelectorAll('.sidebar-nav li[title]').forEach(li => li.removeAttribute('title'));

    document.querySelectorAll('form').forEach(form => {
        form.addEventListener('submit', e => e.preventDefault());
    });

    // Inject "User manual" button into each tab header
    document.querySelectorAll('.screen').forEach(screen => {
        const panelHeader = screen.querySelector('.panel-header, .section-header-row');
        if (panelHeader && !panelHeader.querySelector('[data-action="viewUserManual"]')) {
            const tabId = screen.id;
            const btn = document.createElement('button');
            btn.className = 'btn-secondary btn-sm';
            btn.setAttribute('data-action', 'viewUserManual');
            btn.setAttribute('data-tab', tabId);
            btn.setAttribute('title', 'User Manual');
            btn.innerHTML = '<i data-lucide="book-open" class="icon-14"></i> User Manual';
            panelHeader.appendChild(btn);
        }
    });
    loadLucide();


    window.hideLoader = () => {
        const loader = document.getElementById('initial-loader');
        if (loader) {
            loader.classList.add('fade-out');
            setTimeout(() => {
                loader.style.display = 'none';
            }, 600);
        }
    };

    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    
    const fromVal = getISTDateString(yesterday);
    const toVal = getISTDateString(today);
    
    const fromInput = document.getElementById('orderFrom');
    const toInput = document.getElementById('orderTo');
    const rFrom = document.getElementById('reportFrom');
    const rTo = document.getElementById('reportTo');

    if (fromInput && toInput && !fromInput.value && !toInput.value) {
        fromInput.value = fromVal;
        toInput.value = toVal;
    }
    if (rFrom && rTo && !rFrom.value && !rTo.value) {
        rFrom.value = fromVal;
        rTo.value = toVal;
    }

    // Close open status dropdowns when clicking outside
    document.addEventListener('click', (e) => {
        document.querySelectorAll('.status-dropdown.open').forEach(openDd => {
            if (!openDd.contains(e.target)) {
                openDd.classList.remove('open');
                const sb = openDd.closest('.dw-body');
                if (sb) sb.style.overflowY = '';
                if (openDd._dropdownReposition) {
                    window.removeEventListener('resize', openDd._dropdownReposition);
                    openDd._dropdownReposition = null;
                }
            }
        });
    });

    // Click handler registered BEFORE awaits — ensures clicks work even if Firebase hangs
    document.addEventListener('click', async (e) => {
        try {
            const el = e.target.closest('[data-action], [data-tab]');
            if (!el) return;

            if (window.innerWidth <= 1024) {
                const sidebar = document.getElementById('sidebarNav');
                if (sidebar && sidebar.classList.contains('active')) {
                    const isToggleBtn = el.getAttribute('data-action') === 'toggleSidebar' || el.closest('#mobileHamburger');
                    if (!isToggleBtn) {
                        import('./ui.js').then(u => u.closeSidebar());
                    }
                }
            }

            const action = el.getAttribute('data-action');
            const tab = el.getAttribute('data-tab');
            const id = el.getAttribute('data-id');
            const val = el.getAttribute('data-val');
            const name = el.getAttribute('data-name');
            const price = el.getAttribute('data-price');
            const tag = el.getAttribute('data-tag');
            const oid = el.getAttribute('data-oid');

            const elLabel = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40) || el.id || el.className.split(' ')[0] || 'unknown';
            const ctx = { tag: el.tagName, id: el.id || null, action, tab, dataId: id, dataVal: val, dataName: name, dataOid: oid, text: elLabel };
            logger.action('CLICK', `→ ${action || 'switchTab:' + tab} (${elLabel})`, ctx);

            if (tab) {
                logger.nav('TAB', `Switching to tab: ${tab}`);
                switchTab(tab);
                return;
            }

            if (!action) return;

            // No action-level lock gate here on purpose: `switchTab` already keeps a locked
            // outlet on the SETUP_TABS allowlist, and the database rules refuse order and
            // session writes while `locked` is true. A second client-side gate only produced
            // a paywall popup over setup buttons that are supposed to work.

            switch (action) {

                case 'closeOrderDrawer': logger.info('ORDERS', 'Closing order drawer'); (await useMod('orders')).closeOrderDrawer(); break;
                case 'chatOnWhatsapp': {
                    const phone = el.getAttribute('data-phone');
                    logger.info('CHAT', `Opening WhatsApp chat: ${phone}`);
                    if (phone) window.open(`https://wa.me/${phone.replace(/[^0-9]/g, '')}`, '_blank');
                    break;
                }
                case 'printReceiptById': logger.info('PRINT', `Print receipt: ${id}`); (await useMod('orders')).closeOrderDrawer(); (await useMod('printing')).printReceiptById(id); break;
                case 'printKotById': logger.info('PRINT', `Print KOT: ${id}`); (await useMod('printing')).printKotById(id); break;
                case 'closeReceiptPreview': logger.info('PRINT', 'Close receipt preview'); (await useMod('printing')).closeReceiptPreview(); break;
                case 'printReceiptFromPreview': logger.info('PRINT', 'Print from preview'); (await useMod('printing')).printReceiptFromPreview(); break;
                case 'downloadReceiptPdf': logger.info('PRINT', 'Download receipt PDF'); (await useMod('printing')).downloadReceiptPdf(); break;
                case 'updateStatus': { const v = val || (el.tagName === 'SELECT' ? el.value : null); logger.info('ORDERS', `Update status: ${id} → ${v}`); (await useMod('orders')).updateStatus(id, v); break; }
                case 'toggleStatus': {
                    const dd = el.closest('.status-dropdown');
                    if (!dd) break;
                    const wasOpen = dd.classList.contains('open');

                    // Close every other open dropdown first
                    document.querySelectorAll('.status-dropdown.open').forEach(openDd => {
                        if (openDd !== dd) {
                            openDd.classList.remove('open');
                            const osb = openDd.closest('.dw-body');
                            if (osb) osb.style.overflowY = '';
                            if (openDd._dropdownReposition) {
                                window.removeEventListener('resize', openDd._dropdownReposition);
                                openDd._dropdownReposition = null;
                            }
                        }
                    });

                    dd.classList.toggle('open');
                    const sb = dd.closest('.dw-body');
                    if (wasOpen) {
                        if (sb) sb.style.overflowY = '';
                    } else {
                        if (sb) sb.style.overflowY = 'visible';
                    }

                    if (!wasOpen) {
                        const menu = dd.querySelector('.status-dropdown-menu');
                        if (menu) {
                            menu.style.top = '';
                            menu.style.left = '';
                            menu.style.bottom = '';

                            const positionMenu = () => {
                                const btn = dd.querySelector('.status-dropdown-trigger');
                                if (!btn || !menu.isConnected) return;

                                // Measure relative to the drawer's containing box, not the viewport
                                const containingEl = dd.closest('.drawer-content') || document.body;
                                const containerRect = containingEl.getBoundingClientRect();
                                const r = btn.getBoundingClientRect();

                                const isBody = containingEl === document.body;
                                const availW = isBody ? window.innerWidth : containerRect.width;
                                const availH = isBody ? window.innerHeight : containerRect.height;

                                let left = r.left - containerRect.left;
                                let top = r.bottom - containerRect.top + 4;

                                menu.style.left = left + 'px';
                                menu.style.top = top + 'px';
                                menu.style.bottom = '';

                                const mr = menu.getBoundingClientRect();
                                const menuW = mr.width;
                                const menuH = mr.height;

                                if (left + menuW > availW) left = Math.max(4, availW - menuW - 4);
                                if (left < 4) left = 4;

                                if (top + menuH > availH) {
                                    const flippedTop = (r.top - containerRect.top) - menuH - 4;
                                    top = flippedTop >= 4 ? flippedTop : Math.max(4, availH - menuH - 4);
                                }
                                if (top < 4) top = 4;

                                menu.style.left = left + 'px';
                                menu.style.top = top + 'px';
                            };

                            requestAnimationFrame(positionMenu);

                            dd._dropdownReposition = positionMenu;
                            window.addEventListener('resize', dd._dropdownReposition);
                        }
                    } else if (dd._dropdownReposition) {
                        window.removeEventListener('resize', dd._dropdownReposition);
                        dd._dropdownReposition = null;
                    }
                    break;
                }
                case 'pickStatus': { const dd = el.closest('.status-dropdown'); if (dd) { if (dd._dropdownReposition) { window.removeEventListener('resize', dd._dropdownReposition); dd._dropdownReposition = null; } dd.classList.remove('open'); const sb = dd.closest('.dw-body'); if (sb) sb.style.overflowY = ''; } logger.info('ORDERS', `Status picked: ${id} → ${val}`); (await useMod('orders')).updateStatus(id, val); break; }
                case 'assignRider': logger.info('ORDERS', `Assign rider: ${id} → ${val}`); (await useMod('orders')).assignRider(id, val); break;
                case 'openOrderDrawer': logger.info('ORDERS', `Open order drawer: ${id}`); (await useMod('orders')).openOrderDrawer(id); break;
                case 'viewOrderFromDiscountUsage': {
                    logger.info('DISCOUNT', `View order from discount usage: ${id}`);
                    (await useMod('discountsReports')).closeDiscountsReports?.();
                    (await useMod('orders')).openOrderDrawer(id);
                    break;
                }
                case 'viewReceiptFromUsage': {
                    const orderId = el.getAttribute('data-order-id');
                    logger.info('DISCOUNT', `View receipt from usage: ${orderId || '(none)'}`);
                    if (orderId) (await useMod('printing')).printReceiptById(orderId);
                    else showToast('No order linked to this discount usage', 'info');
                    break;
                }
                case 'markAsPaid': logger.info('ORDERS', `Mark paid: ${id}`); (await useMod('orders')).markAsPaid(id); break;
                case 'deleteCategory': logger.info('CATALOG', `Delete category: ${id}`); (await useMod('catalog')).deleteCategory(id); break;
                case 'removeParent': logger.info('UI', 'Remove parent element'); el.parentElement.remove(); break;
                case 'removeGrandparent': logger.info('UI', 'Remove grandparent element'); el.parentElement.parentElement.remove(); break;
                case 'editRider': logger.info('RIDERS', `Edit rider: ${id}`); (await useMod('riders')).editRider(id); break;
                case 'resetRiderPassword': logger.info('RIDERS', `Reset rider password: ${el.getAttribute('data-email')}`); (await useMod('riders')).resetRiderPassword(el.getAttribute('data-email')); break;
                case 'deleteRider': logger.info('RIDERS', `Delete rider: ${id}`); (await useMod('riders')).deleteRider(id); break;
                case 'settleRider': logger.info('RIDERS', `Settle rider wallet: ${id} (${name})`); (await useMod('riders')).settleRiderWallet(id, name); break;
                case 'saveSettings': logger.info('SETTINGS', 'Save store settings'); (await useMod('settings')).saveStoreSettings(); break;
                case 'saveDeliveredOrder': logger.info('ORDERS', `Save delivered order: ${id} = ${val}`); (await useMod('orders')).saveDeliveredOrder(id, val); break;
                case 'openPOSSelectionModal': logger.info('POS', `Open selection modal: ${id}`); (await useMod('pos')).openPOSSelectionModal(id); break;
                case 'hidePOSSelectionModal': logger.info('POS', 'Hide selection modal'); (await useMod('pos')).hidePOSSelectionModal(); break;
                case 'addToWalkinCartFromModal': logger.info('POS', 'Add to cart from modal'); (await useMod('pos')).addToWalkinCartFromModal(); break;
                case 'addComboToWalkinCart': logger.info('POS', `Add combo to walkin cart: ${id}`); (await useMod('pos')).addComboToWalkinCart(id); break;
                case 'adjustPOSModalQty': logger.info('POS', `Adjust modal qty: ${val}`); (await useMod('pos')).adjustPOSModalQty(parseInt(val, 10)); break;
                case 'openCartAddonPicker': logger.info('POS', `Open cart addon picker: ${id}`); (await useMod('pos')).openCartAddonPicker(id); break;
                case 'walkinQtyChange': logger.info('POS', `Cart qty change: ${id} (${val})`); (await useMod('pos')).walkinQtyChange(id, parseInt(val, 10)); break;
                case 'walkinRemoveItem': logger.info('POS', `Remove from cart: ${id}`); (await useMod('pos')).removeFromWalkinCart(id); break;
                case 'filterWalkinByCategory': logger.info('POS', `Filter by category: ${val}`); (await useMod('pos')).filterWalkinByCategory(val, el); break;
                case 'selectPOSSize': logger.info('POS', `Select size: ${name} (₹${price})`); (await useMod('pos')).selectPOSSize(name, parseFloat(price), el); break;
                case 'togglePOSAddon': logger.info('POS', `Toggle addon: ${name} (₹${price})`); (await useMod('pos')).togglePOSAddon(name, parseFloat(price), el); break;
                case 'triggerClick': {
                    logger.info('UI', `Trigger click: ${val}`);
                    const target = document.getElementById(val);
                    if (target) target.click();
                    break;
                }
                case 'markDelivered': logger.info('ORDERS', `Mark delivered: ${id}`); (await useMod('orders')).updateStatus(id, 'Delivered'); break;
                case 'editDish': logger.info('CATALOG', `Edit dish: ${id}`); (await useMod('catalog')).editDish(id); break;
                case 'deleteDish': logger.info('CATALOG', `Delete dish: ${id}`); (await useMod('catalog')).deleteDish(id); break;
                case 'editCategory': logger.info('CATALOG', `Edit category: ${id}`); (await useMod('catalog')).editCategory(id); break;
                case 'addCombo': logger.info('CATALOG', 'Add combo'); (await useMod('catalog')).showComboModal(); break;
                case 'editCombo': logger.info('CATALOG', `Edit combo: ${id}`); (await useMod('catalog')).showComboModal(id); break;
                case 'deleteCombo': logger.info('CATALOG', `Delete combo: ${id}`); (await useMod('catalog')).deleteCombo(id); break;
                case 'viewUserManual': {
                    logger.info('CATALOG', `Show user manual for combo: ${id}`);
                    const title = 'Combo Offers';
                    const content = `
                        <strong>Create Combo Offers</strong><br>
                        • Click <strong>Add Combo</b> to create a new combo offer.<br>
                        • Fill in combo name, select dishes and quantities.<br>
                        • Set discount type (Percentage % off or Fixed Amount ₹ off) and value.<br>
                        • Set active date range (start date and end date).<br>
                        • Set optional caps: total redemptions, per customer, per day.<br>
                        • Enter a <strong>Coupon Code</strong> to require customers to enter it at checkout.<br>
                        <br>
                        <strong>How combos appear to customers:</strong><br>
                        • Combos appear at the top of the customer QR menu and WhatsApp webview in a "Combo Offers" section.<br>
                        • Each combo card shows: combo name, items with quantities, original price → combo price, discount badge.<br>
                        • Customers click "Add Combo" to add all items to cart at once.<br>
                        • Customers can click a combo card to see full details in a popup modal with an "Add to Cart" button.
                    `;
                    showUserManual(title, content);
                    break;
                }
                case 'adjustStock': logger.info('INVENTORY', `Adjust stock: ${id} (${val})`); (await useMod('inventory')).adjustStock(id, parseInt(val, 10)); break;
                case 'editInventoryItem': logger.info('INVENTORY', `Edit item: ${id}`); (await useMod('inventory')).editInventoryItem(id); break;
                case 'deleteInventoryItem': logger.info('INVENTORY', `Delete item: ${id}`); (await useMod('inventory')).deleteInventoryItem(id); break;
                case 'viewStockHistory': {
                    logger.info('INVENTORY', `View stock history: ${id}`);
                    const extras = await useMod('inventory-extras');
                    extras.viewStockHistory(id, el.getAttribute('data-name'));
                    break;
                }
                case 'exportInventoryCSV': logger.info('INVENTORY', 'Export CSV'); (await useMod('inventory-extras')).exportInventoryCSV(); break;
                case 'triggerInventoryImport': logger.info('INVENTORY', 'Trigger CSV import'); (await useMod('inventory-extras')).triggerInventoryImport(); break;
                case 'showRiderModal':
                case 'showAddRiderModal': logger.info('RIDERS', 'Open add rider modal'); (await useMod('riders')).showRiderModal(); break;
                case 'closeModal':
                case 'hideReauthModal':
                case 'hideInventoryModal': {
                    const modal = el.closest('.modal');
                    logger.info('MODAL', `Close modal: ${modal?.id || 'unknown'}`);
                    if (modal) {
                        modal.classList.add('hidden');
                        modal.classList.remove('active', 'flex');
                    }
                    break;
                }
                case 'completeSiteRefresh': logger.warn('SYSTEM', 'Nuclear refresh triggered'); completeSiteRefresh(); break;
                case 'toggleNotificationSheet': logger.info('NOTIF', 'Toggle notification sheet'); (await useMod('notifications')).toggleNotificationSheet(); break;
                case 'toggleSidebar': logger.info('UI', 'Toggle sidebar'); toggleSidebar(); break;
                case 'toggleMobileCart': {
                    logger.info('POS', 'Toggle mobile cart');
                    toggleMobileCart(true);
                    break;
                }
                case 'openOutletInNewTab': logger.info('OUTLET', 'Open outlet in new tab'); openOutletInNewTab(); break;

                case 'userLogout': logger.warn('AUTH', 'User logout'); userLogout(); break;
                case 'installPWA': logger.info('PWA', 'Install PWA'); installPWA(); break;
                case 'removeRow': logger.info('UI', 'Remove row'); el.closest('tr').remove(); break;
                case 'addFeeSlab': logger.info('SETTINGS', 'Add delivery fee slab'); (await useMod('settings')).addFeeSlab(); break;
                case 'migrateAddons': logger.warn('CATALOG', 'Migrate addons to categories'); (await useMod('catalog')).migrateAddonsToCategories(); break;
                case 'runImageMigration': logger.warn('CATALOG', 'Run image migration'); (await useMod('catalog')).runImageMigration(); break;
                case 'clearWalkinCart': logger.info('POS', 'Clear walkin cart'); (await useMod('pos')).clearWalkinCart(); break;
                case 'endShift': logger.info('POS', 'End shift'); (await useMod('pos')).endShift(); break;
                case 'sendToTable': (await useMod('pos')).sendToTable(); break;
            case 'submitWalkinSale': logger.info('POS', 'Submit walkin sale'); (await useMod('pos')).submitWalkinSale(); break;
                case 'addCategory': logger.info('CATALOG', 'Add category'); (await useMod('catalog')).addCategory(); break;

                case 'openPromotionsGuide': {
                    logger.info('PROMO', 'Open promotions guide');
                    const { renderPromotionsGuide } = await useMod('promotions-guide');
                    renderPromotionsGuide(document.getElementById('promotionsGuideBody'));
                    document.getElementById('promotionsGuideModal')?.classList.add('active');
                    break;
                }
                case 'closePromotionsGuide': logger.info('PROMO', 'Close promotions guide'); document.getElementById('promotionsGuideModal')?.classList.remove('active'); break;
                case 'openPageGuide': {
                    logger.info('HELP', 'Open page guide');
                    const { renderPageGuide } = await useMod('page-guide');
                    renderPageGuide(document.getElementById('pageGuideBody'));
                    document.getElementById('pageGuideModal')?.classList.add('active');
                    break;
                }
                case 'closePageGuide': logger.info('HELP', 'Close page guide'); document.getElementById('pageGuideModal')?.classList.remove('active'); break;
                case 'openActivityLog': renderActivityLog(); document.getElementById('activityLogModal')?.classList.add('active'); break;
                case 'closeActivityLog': document.getElementById('activityLogModal')?.classList.remove('active'); break;
                case 'clearActivityLog': logger.clear(); renderActivityLog(); break;
                case 'copyActivityLog': {
                    const text = logger.history().map(e => `[${e.ts}] ${e.level.toUpperCase()} ${e.category}: ${e.message}`).join('\n');
                    navigator.clipboard?.writeText(text).then(() => showToast('Logs copied to clipboard', 'success'));
                    break;
                }
                case 'pickPromoTemplate': {
                    logger.info('PROMO', 'Open template picker');
                    const { renderTemplatePicker } = await useMod('promotions-templates');
                    renderTemplatePicker(document.getElementById('promoTemplatePickerBody'));
                    document.getElementById('promoTemplatePickerModal')?.classList.add('active');
                    break;
                }
                case 'closePromoTemplatePicker': logger.info('PROMO', 'Close template picker'); document.getElementById('promoTemplatePickerModal')?.classList.remove('active'); break;
                case 'newDiscount': logger.info('DISCOUNT', 'New discount'); window.__discounts?.openEditor(null); break;
                case 'editDiscount': logger.info('DISCOUNT', `Edit discount: ${el.dataset.id}`); window.__discounts?.openEditor(el.dataset.id); break;
                case 'closeDiscountEditor': logger.info('DISCOUNT', 'Close editor'); window.__discounts?.closeEditor(); break;
                case 'saveDiscount': logger.info('DISCOUNT', 'Save discount'); window.__discounts?.save(); break;
                case 'discStepNext': window.__discounts?.stepNext(); break;
                case 'discStepPrev': window.__discounts?.stepPrev(); break;
                case 'closeTableBillReview': logger.info('TABLES', 'Close bill review'); window.__tables?.closeBillReview(); break;
                case 'applyTableBillCoupon': logger.info('TABLES', 'Apply table bill coupon'); window.__tables?.applyBillCoupon(); break;
                case 'clearTableBillCoupon': logger.info('TABLES', 'Clear table bill coupon'); window.__tables?.clearBillCoupon(); break;
                case 'toggleTableBillOffersPanel': logger.info('TABLES', 'Toggle table bill offers panel'); window.__tables?.toggleBillOffers(); break;
                case 'applyTableOfferFromPanel': {
                    const code = el.getAttribute('data-code');
                    logger.info('TABLES', `Apply table bill offer from panel: ${code}`);
                    window.__tables?.applyBillOfferFromPanel(code);
                    break;
                }
                case 'confirmTableBillPayment': logger.info('TABLES', 'Confirm table bill payment'); window.__tables?.confirmBillPayment(); break;
                case 'deleteDiscount': logger.info('DISCOUNT', `Delete discount: ${el.dataset.id}`); window.__discounts?.remove(el.dataset.id); break;
                case 'viewDiscountUsage': logger.info('DISCOUNT', `View discount usage: ${el.dataset.id}`); (await useMod('discountsReports')).openDiscountUsageDirect?.(el.dataset.id); break;
                case 'openDiscountsReports': logger.info('DISCOUNT', 'Open discount reports'); (await useMod('discountsReports')).openDiscountsReports?.(); break;
                case 'closeDiscountsReports': logger.info('DISCOUNT', 'Close discount reports'); (await useMod('discountsReports')).closeDiscountsReports?.(); break;
                case 'setDiscountReportRange': logger.info('DISCOUNT', 'Set report range'); (await useMod('discountsReports')).setDiscountReportRange?.(el); break;
                case 'refreshDiscountsReport': logger.info('DISCOUNT', 'Refresh report'); (await useMod('discountsReports')).refreshDiscountsReport?.(); break;
                case 'exportDiscountsReport': logger.info('DISCOUNT', 'Export report'); (await useMod('discountsReports')).exportDiscountsReport?.(); break;
                case 'viewCodeUses': {
                    const discId = el.getAttribute('data-discount-id');
                    logger.info('DISCOUNT', `View code uses: ${discId}`);
                    await (await useMod('discountsReports')).openCodeUses?.(discId);
                    break;
                }
                case 'closeCodeUsesPanel':
                    logger.info('DISCOUNT', 'Close code uses panel');
                    (await useMod('discountsReports')).closeCodeUsesPanel?.();
                    break;
                case 'generateCouponCode': {
                    logger.info('DISCOUNT', 'Generate coupon code');
                    const prefix = (document.getElementById('discCouponPrefix')?.value || '').trim().toUpperCase();
                    const code = (await useMod('discountsReports')).generateCouponCode?.(prefix);
                    const input = document.getElementById('discCouponCode');
                    if (input && code) input.value = code;
                    break;
                }
                case 'addSizeField': logger.info('CATALOG', 'Add size field'); (await useMod('catalog')).addSizeField(); break;
                case 'addDishAddonField': logger.info('CATALOG', 'Add dish addon field'); (await useMod('catalog')).addDishAddonField(); break;
                case 'addCategoryAddonField': logger.info('CATALOG', 'Add category addon field'); (await useMod('catalog')).addCategoryAddonField(); break;
                case 'addCategoryEditAddon': logger.info('CATALOG', 'Add category edit addon field'); (await useMod('catalog')).addCategoryEditAddonField(); break;
                case 'saveCategory': logger.info('CATALOG', 'Save category'); (await useMod('catalog')).saveCategoryEdits(); break;
                case 'hideCategoryModal': logger.info('CATALOG', 'Hide category modal'); (await useMod('catalog')).hideCategoryModal(); break;
                case 'saveRiderAccount': logger.info('RIDERS', 'Save rider account'); (await useMod('riders')).saveRiderAccount(); break;
                case 'applyWalkinDiscount': {
                    const id = el.getAttribute('data-id');
                    logger.info('POS', `Apply discount offer: ${id}`);
                    (await useMod('pos')).setPinnedDiscount(id);
                    break;
                }
                case 'applyWalkinCoupon': {
                    const couponVal = document.getElementById('walkinCouponCode')?.value;
                    logger.info('POS', `Apply coupon: ${couponVal}`);
                    (await useMod('pos')).applyWalkinCoupon();
                    break;
                }
                case 'clearWalkinCoupon': {
                    logger.info('POS', 'Clear coupon');
                    (await useMod('pos')).clearWalkinCoupon();
                    break;
                }
                case 'toggleWalkinOffersPanel': {
                    logger.info('POS', 'Toggle active offers panel');
                    (await useMod('pos')).toggleWalkinOffersPanel();
                    break;
                }
                case 'applyOfferFromPanel': {
                    const code = el.getAttribute('data-code');
                    logger.info('POS', `Apply offer from panel: ${code}`);
                    (await useMod('pos')).applyOfferFromPanel(code);
                    break;
                }
                case 'loadMoreOrders': logger.info('ORDERS', 'Load more orders'); (await useMod('orders')).loadMoreOrders(); break;
                case 'selectWalkinPayment': {
                    const method = el.getAttribute('data-method');
                    logger.info('POS', `Select payment: ${method}`);
                    (await useMod('pos')).selectWalkinPayment(method, el);
                    break;
                }
                case 'previewPromo':
                    (await useMod('promotions'))._preview?.();
                    break;
                case 'sendTestPromo':
                    (await useMod('promotions'))._sendTest?.();
                    break;
                case 'openTableDrawerByOrder': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Open table drawer by order'); window.__tables?.openDrawerByOrder?.(el.getAttribute('data-order-id') || id); break;
                case 'openTableDrawer': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Open table drawer'); window.__tables?.openDrawer?.(id); break;
                case 'editTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Edit table'); window.__tables?.openEditor?.(id); break;
                case 'deleteTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Delete table'); window.__tables?.delete?.(id); break;
                case 'enableTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Enable table'); window.__tables?.setTableEnabled?.(id, true); break;
                case 'disableTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Disable table'); window.__tables?.setTableEnabled?.(id, false); break;
                case 'requestBillForTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Request bill'); window.__tables?.requestBill?.(id); break;
                case 'requestBillForGroup': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Request bill for group'); window.__tables?.requestBillForGroup?.(id, el.getAttribute('data-group-id')); break;
                case 'makePaymentForGroup': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Mark group paid'); window.__tables?.makePaymentForGroup?.(id, el.getAttribute('data-group-id')); break;
                case 'makePaymentForTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Make payment'); window.__tables?.makePaymentForTable?.(id); break;
                case 'closeExpiredSession': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Close expired session'); window.__tables?.closeExpiredSession?.(id); break;
                case 'printTableKOT': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Print KOT'); window.__tables?.printKOT?.(id); break;
                case 'printSessionBill': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Print session bill'); window.__tables?.printSessionBill?.(id); break;
                case 'printBillForGroup': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Print bill for group'); window.__tables?.printBillForGroup?.(id, el.getAttribute('data-group-id')); break;
                case 'advanceTableOrder': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Advance order'); window.__tables?.advanceOrder?.(id, el.getAttribute('data-next')); break;
                case 'jumpToOrderInOrdersTab': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Jump to order'); window.__tables?.jumpToOrder?.(id); break;
                case 'openTableQr': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Open table QR'); window.__tables?.openQr?.(id); break;
                case 'closeSessionForTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Close session'); window.__tables?.closeSession?.(id); break;
                case 'cancelSessionForTable': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Cancel session'); window.__tables?.cancelSession?.(id); break;
                case 'voidTableBill': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Void payment'); window.__tables?.voidTableBill?.(id, el.getAttribute('data-group-id')); break;
                case 'recordWalkout': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Record walkout'); window.__tables?.recordWalkout?.(id, el.getAttribute('data-session-id')); break;
                case 'resolveTableRequest': if (e.target.closest('#tab-tables')) break; logger.info('TABLES', 'Resolve table request'); window.__tables?.resolveTableRequest?.(id); break;
                case 'custExportExcel': logger.info('CUSTOMERS', 'Export Excel'); (await useMod('customers')).downloadCustomerExcel(); break;
                case 'custExportPDF': logger.info('CUSTOMERS', 'Export PDF'); (await useMod('customers')).downloadCustomerPDF(); break;
                case 'expExportExcel': logger.info('EXPENSES', 'Export Excel'); (await useMod('expenses')).downloadExpenseExcel(); break;
                case 'expExportPDF': logger.info('EXPENSES', 'Export PDF'); (await useMod('expenses')).downloadExpensePDF(); break;
                case 'expReportExportExcel': logger.info('EXPENSES', 'Export Report Excel'); (await useMod('expenses')).downloadReportExcel(); break;
                case 'expReportExportPDF': logger.info('EXPENSES', 'Export Report PDF'); (await useMod('expenses')).downloadReportPDF(); break;
                case 'openAddExpense': logger.info('EXPENSES', 'Open Add Expense'); (await useMod('expenses')).openAddExpenseModal(); break;
                case 'closeExpenseModal': logger.info('EXPENSES', 'Close Expense Modal'); (await useMod('expenses')).closeExpenseModal(); break;
                case 'openExpenseCategories': logger.info('EXPENSES', 'Open Category Form'); (await useMod('expenses')).openExpenseCategoryForm(); break;
                case 'closeExpenseCategoryForm': logger.info('EXPENSES', 'Close Category Form'); (await useMod('expenses')).closeExpenseCategoryForm(); break;
                case 'saveExpenseSettings': logger.info('EXPENSES', 'Save Settings'); (await useMod('expenses')).saveExpenseSettings(); break;
                case 'seedExpenseCategories': logger.info('EXPENSES', 'Seed Categories'); (await useMod('expenses')).seedExpenseCategories(); break;
                case 'editExpense': logger.info('EXPENSES', 'Edit Expense'); (await useMod('expenses')).editExpense(id); break;
                case 'deleteExpense': logger.info('EXPENSES', 'Delete Expense'); (await useMod('expenses')).deleteExpense(id); break;
                case 'editExpenseCategory': logger.info('EXPENSES', 'Edit Category'); (await useMod('expenses')).editExpenseCategory(id); break;
                case 'deleteExpenseCategory': logger.info('EXPENSES', 'Delete Category'); (await useMod('expenses')).deleteExpenseCategory(id); break;
                case 'clearExpenseFilters': logger.info('EXPENSES', 'Clear Filters'); (await useMod('expenses')).clearExpenseHistoryFilters(); break;
                case 'approveExpense': logger.info('EXPENSES', 'Approve Expense'); (await useMod('expenses')).approveExpense(id); break;
                case 'rejectExpense': logger.info('EXPENSES', 'Reject Expense'); (await useMod('expenses')).rejectExpense(id); break;
                default:
                    logger.warn('CLICK', `Unhandled action: ${action}`, { el: el.outerHTML.slice(0, 200) });
            }
        } catch (err) {
            logger.error('CLICK', `Click handler error: ${err.message}`, err);
            showToast("An error occurred: " + err.message, "error");
        }
    });

    const demoMode = await initDemoMode();
    initAuth();
    // D2: unverified owners see the "verify your email to go live" banner. Safe to
    // start before auth resolves — it subscribes to onAuthStateChanged itself.
    import('./features/email-verify.js').then((m) => m.initEmailVerification())
        .catch((e) => console.warn('[EmailVerify] init failed:', e && e.message));
    if (demoMode) console.log('[Demo] live demo mode active');
    (await useMod('rider-analytics')).initRiderAnalytics();
    (await useMod('inventory')).initInventory();

    await loadLucide();
    const overlay = document.getElementById('authOverlay');
    const layout = document.querySelector('.layout');
    if (overlay) window.lucide.createIcons({ root: overlay });
    if (layout) window.lucide.createIcons({ root: layout });

    let _staticListenersBound = false;
    const setupStaticListeners = () => {
        if (_staticListenersBound) return;
        _staticListenersBound = true;
        document.addEventListener('error', (e) => {
            if (e.target.tagName === 'IMG') {
                e.target.src = 'data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'150\' height=\'150\' viewBox=\'0 0 150 150\'%3E%3Crect width=\'100%25\' height=\'100%25\' fill=\'%23eee\'/%3E%3Ctext x=\'50%25\' y=\'50%25\' dominant-baseline=\'middle\' text-anchor=\'middle\' font-family=\'sans-serif\' font-size=\'12\' fill=\'%23999\'%3ENo Image%3C/text%3E%3C/svg%3E';
            }
        }, true);

        const bindClickTo = (btnId, targetId) => {
            const btn = document.getElementById(btnId);
            if (btn) btn.addEventListener('click', () => {
                const target = document.getElementById(targetId);
                if (target) target.click();
            });
        };

        document.addEventListener('click', (e) => {
            if (e.target.closest('.close-btn, .cancel-dish-btn, .btn-hide-modal')) {
                const modal = e.target.closest('.modal');
                if (modal) {
                    modal.classList.remove('active', 'flex');
                    modal.classList.add('hidden');
                    document.body.style.overflow = '';
                }
            }
        });

        const orderOverlay = document.getElementById('orderDrawerOverlay');
        if (orderOverlay) {
            orderOverlay.addEventListener('click', () => {
                useMod('orders').then(o => o.closeOrderDrawer());
            });
        }

        document.querySelectorAll('.btn-add-dish').forEach(btn => {
            btn.addEventListener('click', async () => {
                const { showAddDishChoice } = await useMod('catalog');
                showAddDishChoice();
            });
        });
        document.querySelectorAll('.btn-open-menu-bank').forEach(btn => {
            btn.addEventListener('click', async () => {
                (await useMod('menu-bank')).openMenuBankBrowser();
            });
        });
        document.getElementById('btnMigrateDishAddons')?.addEventListener('click', async () => {
            (await useMod('catalog')).migrateAddonsToCategories();
        });
        bindClickTo('btnChangeCatPhoto', 'catFile');

        document.getElementById('catFile')?.addEventListener('change', (e) => {
            previewImage(e.target, 'catPreview');
        });

        bindClickTo('btnUploadRiderPhoto', 'riderPhotoInput');
        document.getElementById('riderPhotoInput')?.addEventListener('change', (e) => {
            previewImage(e.target, 'riderProfilePreview');
        });

        document.getElementById('riderSearchInput')?.addEventListener('input', debounce(async (e) => {
            (await useMod('riders')).renderRiders(e.target.value);
        }, 200));

        bindClickTo('btnUploadAadhar', 'aadharPhotoInput');
        document.getElementById('aadharPhotoInput')?.addEventListener('change', (e) => {
            previewImage(e.target, 'aadharPreview');
        });

        document.getElementById('btnClearAllNotif')?.addEventListener('click', async () => {
            (await useMod('notifications')).clearAllNotifications();
        });
        document.getElementById('btnClearNotificationsBottom')?.addEventListener('click', async () => {
            (await useMod('notifications')).clearAllNotifications();
        });
        
        document.getElementById('btnEnableNotif')?.addEventListener('click', async () => {
            (await useMod('notifications')).requestNotificationPermission();
        });
        document.getElementById('btnTestNotif')?.addEventListener('click', async () => {
            (await useMod('notifications')).testNotification();
        });

        // Login is handled by auth.js initAuth()

        document.getElementById('btnSaveSettings')?.addEventListener('click', async () => {
            (await useMod('settings')).saveStoreSettings();
        });
        document.getElementById('btnQuickToggleOutlet')?.addEventListener('click', async () => {
            (await useMod('settings')).quickUpdateOutletStatus();
        });
        document.getElementById('btnAddFeeSlab')?.addEventListener('click', async () => {
            (await useMod('settings')).addFeeSlab();
        });
        document.getElementById('btnMigrateAddons')?.addEventListener('click', async () => {
            (await useMod('catalog')).migrateAddonsToCategories();
        });
        document.getElementById('btnRunImageMigration')?.addEventListener('click', async () => {
            (await useMod('catalog')).runImageMigration();
        });

        document.getElementById('btnShowPOSSelection')?.addEventListener('click', async () => {
            (await useMod('pos')).openPOSSelectionModal();
        });
        document.getElementById('btnPosPrintLast')?.addEventListener('click', async () => {
            (await useMod('printing')).reprintLastPosReceipt();
        });

        bindClickTo('btnUpdateDishPhoto', 'dishFile');
        document.getElementById('dishFile')?.addEventListener('change', (e) => {
            previewImage(e.target, 'dishPreview');
        });
        document.getElementById('saveDishBtn')?.addEventListener('click', async () => {
            (await useMod('catalog')).saveDish();
        });

        bindClickTo('btnChangeCatEditPhoto', 'catEditFile');
        document.getElementById('catEditFile')?.addEventListener('change', (e) => {
            previewImage(e.target, 'catEditPreview');
        });
        document.getElementById('btnSaveCategory')?.addEventListener('click', async () => {
            (await useMod('catalog')).saveCategoryEdits();
        });
        document.getElementById('btnAddCatEditAddon')?.addEventListener('click', async () => {
            (await useMod('catalog')).addCategoryEditAddonField();
        });

        const setupPassToggle = (btnId, inputId) => {
            const btn = document.getElementById(btnId);
            const input = document.getElementById(inputId);
            if (btn && input) {
                btn.addEventListener('click', async () => {
                    const isPass = input.type === 'password';
                    input.type = isPass ? 'text' : 'password';
                    btn.innerHTML = isPass ? '<i data-lucide="eye-off" class="icon-16"></i>' : '<i data-lucide="eye" class="icon-16"></i>';
                    await loadLucide();
                    window.lucide.createIcons({ root: btn });
                });
            }
        };

        setupPassToggle('btnToggleWifiPass', 'settingWifiPass');
        setupPassToggle('btnToggleRiderPass', 'riderPass');

        const reportOutletFilter = document.getElementById('reportOutletFilter');
        if (reportOutletFilter) {
            reportOutletFilter.addEventListener('change', async (e) => {
                const r = await useMod('analytics');
                if (r.setOutletFilter) r.setOutletFilter(e.target.value);
            });
        }

        document.getElementById('btnDownloadExcel')?.addEventListener('click', async () => {
            const r = await useMod('analytics');
            r.downloadExcel?.();
        });
        document.getElementById('btnDownloadPDF')?.addEventListener('click', async () => {
            const r = await useMod('analytics');
            r.downloadPDF?.();
        });
    };
    setupStaticListeners();

    document.addEventListener('change', async (e) => {
        try {
            const el = e.target;
            if (el.id === 'walkinCustPhone') (await useMod('pos')).checkWalkinCustomer();
            const action = el.getAttribute('data-action');
            if (!action) return;
            const id = el.getAttribute('data-id');
            const val = el.value;

            logger.action('CHANGE', `→ ${action} (id=${id || '-'}, val=${val})`);

            switch (action) {
                case 'updateStatus': (await useMod('orders')).updateStatus(id, val); break;
                case 'assignRider': (await useMod('orders')).assignRider(id, val); break;
                case 'toggleDish': (await useMod('catalog')).toggleDishAvailable(id, el.checked); break;
                case 'togglePOSAddon':
                    (await useMod('pos')).togglePOSAddon(el.getAttribute('data-name'), parseFloat(el.getAttribute('data-price')), el);
                    break;
                case 'previewImage':
                    previewImage(el, el.getAttribute('data-preview-id'));
                    break;
                case 'switchOutlet': switchOutlet(val); break;
            }
        } catch (err) {
            logger.error('CHANGE', `Change handler error: ${err.message}`, err);
        }
    });

    document.addEventListener('input', async (e) => {
        const el = e.target;
        if (!el.id) return;
        const val = el.value;
        // POS owns its debounced search listener in loadWalkinMenu.
        if (el.id === 'orderSearch') {
            _debouncedFilterOrders(val);
        } else if (el.id === 'customerSearch') {
            (await useMod('customers')).filterCustomers(val);
        } else if (el.id === 'menuSearch') {
            _debouncedFilterMenu(val);
        } else if (el.id === 'categorySearch') {
            (await useMod('catalog')).filterCategories(val);
        } else if (el.id === 'inventorySearch') {
            (await useMod('inventory')).setInventorySearch(val);
        }
    });

    document.getElementById('inventoryImportInput')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (file) {
            logger.info('INVENTORY', `Import file selected: ${file.name} (${file.size} bytes)`);
            (await useMod('inventory-extras')).handleInventoryImportFile(file);
            e.target.value = '';
        }
    });
    
    const triggerOrderRender = () => {
        logger.info('ORDERS', 'Date range changed, reloading orders');
        useMod('orders').then(o => {
            o.initRealtimeListeners();
            if (state.currentActiveTab === 'orders') o.loadOrdersPage(true);
        });
    };
    document.getElementById('orderFrom')?.addEventListener('change', triggerOrderRender);
    document.getElementById('orderTo')?.addEventListener('change', triggerOrderRender);

    document.addEventListener('keydown', async (e) => {
        if (e.key === 'Escape') {
            logger.info('KEYBOARD', 'Escape pressed');
            // Only a modal that is actually RENDERED may swallow the Escape.
            // #userManualModal keeps `.modal.active` while it is hidden with
            // `display:none`, so a plain class query made every Escape close
            // that invisible modal instead of the open drawer.
            const activeModal = [...document.querySelectorAll('.modal.active:not(.hidden)')].find((m) => {
                const st = getComputedStyle(m);
                return st.display !== 'none' && st.visibility !== 'hidden' && m.getClientRects().length > 0;
            });
            if (activeModal) {
                if (activeModal._kbClose) {
                    activeModal._kbClose();
                } else {
                    activeModal.classList.add('hidden');
                    activeModal.classList.remove('active', 'flex');
                    activeModal._kbRestore?.();
                }
                document.body.style.overflow = '';
                logger.info('MODAL', `Closed via Escape: ${activeModal.id || 'unknown'}`);
                return;
            }

            if (window.innerWidth <= 1024) {
                import('./ui.js').then(u => u.closeSidebar());
            }

            await Promise.all([
                useMod('orders').then(o => o.closeOrderDrawer()),
                useMod('notifications').then(n => n.toggleNotificationSheet(false)),
                useMod('pos').then(p => p.hidePOSSelectionModal())
            ]);
        }
    });

    // Keyboard activation for non-native controls (divs/rows/ths carrying tabindex).
    // defaultPrevented guard: an element with its own Enter/Space handler that
    // called preventDefault() already claimed the key — no double-fire.
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        if (e.defaultPrevented) return;
        const el = e.target;
        if (!el || el.nodeType !== 1) return;
        if (el.matches('button, a[href], input, select, textarea')) return;
        if (!el.hasAttribute('tabindex') || el.getAttribute('tabindex') === '-1') return;
        e.preventDefault();
        el.click();
    });

    // Focusability sweep: every delegated control must be tab-reachable.
    let _kbSweepQueued = false;
    const _kbSweep = () => {
        _kbSweepQueued = false;
        document.querySelectorAll('[data-action], [data-tab], [data-sort]').forEach(el => {
            if (el.hasAttribute('tabindex')) return;
            if (el.matches('button, a[href], input, select, textarea, .sidebar-overlay')) return;
            el.setAttribute('tabindex', '0');
        });
    };
    new MutationObserver(() => {
        if (_kbSweepQueued) return;
        _kbSweepQueued = true;
        requestAnimationFrame(_kbSweep);
    }).observe(document.body, { childList: true, subtree: true });
    _kbSweep();

    document.addEventListener('submit', (e) => {
        const form = e.target;
        if (!form || form === document.body) return;
        logger.info('FORM', `Form submit: id=${form.id || '(none)'} class=${form.className?.slice(0, 50) || '-'}`);
    });

    document.addEventListener('focusin', (e) => {
        const el = e.target;
        if (el.id && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
            logger.data('INPUT', `Focus: #${el.id} (${el.type || el.tagName.toLowerCase()})`);
        }
    });

    // Live activity log streaming into the modal
    const logContainer = () => document.getElementById('activityLogEntries');
    const logCount = () => document.getElementById('activityLogCount');
    const appendLogEntry = (entry) => {
        const c = logContainer();
        if (!c) return;
        const colors = { info:'#3b82f6', success:'#10b981', warn:'#f59e0b', error:'#ef4444', action:'#8b5cf6', nav:'#06b6d4', data:'#64748b', firebase:'#f97316' };
        const row = document.createElement('div');
        row.style.cssText = 'padding:2px 0; border-bottom:1px solid rgba(255,255,255,0.04); display:flex; gap:8px; align-items:flex-start;';
        row.innerHTML = `<span style="color:#64748b; min-width:80px; flex-shrink:0;">${entry.ts}</span><span style="color:${colors[entry.level] || '#94a3b8'}; font-weight:700; min-width:90px; flex-shrink:0;">${entry.level.toUpperCase()}</span><span style="color:#cbd5e1; min-width:90px; flex-shrink:0;">${entry.category}</span><span style="color:#e2e8f0; flex:1; word-break:break-word;">${escapeHtml(entry.message)}</span>`;
        c.appendChild(row);
        const body = document.getElementById('activityLogBody');
        if (body) body.scrollTop = body.scrollHeight;
        if (logCount()) logCount().textContent = `${c.children.length} entries`;
    };
    window.addEventListener('admin:log', (e) => appendLogEntry(e.detail));
    document.getElementById('activityLogFilter')?.addEventListener('change', renderActivityLog);

    function renderActivityLog() {
        const c = logContainer();
        if (!c) return;
        const filter = document.getElementById('activityLogFilter')?.value || '';
        c.innerHTML = '';
        const entries = logger.history();
        const filtered = filter ? entries.filter(e => {
            if (filter === 'WARN') return e.level === 'warn';
            if (filter === 'ERROR') return e.level === 'error';
            if (filter === 'SUCCESS') return e.level === 'success';
            return e.category === filter || e.level === filter.toLowerCase();
        }) : entries;
        filtered.forEach(appendLogEntry);
        if (logCount()) logCount().textContent = `${filtered.length} of ${entries.length} entries`;
    }

    // bfcache: no beforeunload listener — use pagehide instead
    window.addEventListener('pagehide', () => {
        // cleanup handled by visibilitychange in individual modules
    });

    // ponytail: audit log is super/supreme-readable only (cross-tenant leak fix);
    // everyone else would just burn a denied read + a warn, so only supers prune.
    if (state.adminData?.isSuper || state.adminData?.isSupreme) pruneOldLogs();

    // Never infer delivery from the configured sending switch.
    function renderBotHealth() {
        const el = document.getElementById('promoKillWidgetBotStatus');
        if (!el) return;
        const seen = Number(window._botLastSeen);
        const age = Math.max(0, Math.floor((Date.now() - seen) / 60000));
        const ago = age < 1 ? 'just now' : age < 60 ? age+' min ago' : age < 1440 ? Math.floor(age/60)+' h ago' : Math.floor(age/1440)+' days ago';
        const syncLost = document.getElementById('connectionBanner')?.dataset.issue === 'true';
        const route = window._waRoute;
        const action = document.getElementById('fhCheckWhatsapp');
        if (action) action.hidden = !state.adminData || !canAccessTab('chat') || window._botOnline === true || syncLost || route==='checking';
        el.textContent = syncLost ? 'Bot status unavailable while reconnecting.' :
            window.__demoMode ? 'Demo only · Messages stay in this dashboard.' :
            route === 'checking' ? 'Checking WhatsApp connection…' :
            route === 'cloud-linked' ? 'WhatsApp Cloud linked · Check delivery in WhatsApp.' :
            route === 'cloud-inactive' ? 'WhatsApp Cloud inactive · Ask the platform admin to check the linked number.' :
            route === 'cloud-unknown' || route === 'unknown' ? 'WhatsApp connection could not be verified.' :
            window._botOnline === true ? 'WhatsApp bot online' :
            window._botOnline === false ? (seen ? 'Bot offline · Last contact '+ago+'. Check the WhatsApp connection.' : 'No bot heartbeat. Check WhatsApp setup.') :
            'Checking WhatsApp connection…';
        el.className = !syncLost && window._botOnline === true ? 'text-success' : 'text-muted-small';
    }
    window.addEventListener('botStatusChange', renderBotHealth);
    window.addEventListener('fh-sync', renderBotHealth);
    document.addEventListener('tenantResolved', renderBotHealth);
    setInterval(renderBotHealth, 60000);
    renderBotHealth();
});

console.log("\uD83D\uDE80 FoodHubbie ERP Modules Loaded");

// Show user manual modal for a specific tab
window.showUserManual = (tabId, title) => {
    const modal = document.getElementById('userManualModal');
    const titleEl = document.getElementById('umTitle');
    const contentEl = document.getElementById('umContent');
    if (!modal || !titleEl || !contentEl) return;

    const manuals = {
        combos: {
            title: 'Combos — Combo Offers',
            content: `
                <strong>Create Combo Offers</strong><br>
                • Click <strong>Add Combo</strong> to create a new combo offer.<br>
                • Fill in combo name, select dishes and quantities.<br>
                • Set discount type (Percentage % off or Fixed Amount ₹ off) and value.<br>
                • Set active date range (start date and end date).<br>
                • Set optional caps: total redemptions, per customer, per day.<br>
                • Enter a <strong>Coupon Code</strong> to require customers to enter it at checkout.<br>
                <br>
                <strong>How combos appear to customers:</strong><br>
                • Combos appear at the top of the customer QR menu and WhatsApp webview in a "Combo Offers" section.<br>
                • Each combo card shows: combo name, items with quantities, original price → combo price, discount badge.<br>
                • Customers click "Add Combo" to add all items to cart at once.<br>
                • Customers can click a combo card to see full details in a popup modal with an "Add to Cart" button.
            `
        },
        orders: {
            title: 'Orders',
            content: `
                <strong>Order Management</strong><br>
                • View all customer orders with status, totals, and timestamps.<br>
                • Use filters to filter by date, status, or search by order ID/customer name.<br>
                • Click an order to view detailed items and customer information.<br>
                • Change order status (Placed, Preparing, Ready, Served, Cancelled) as needed.<br>
                • Orders are auto-attached to the active session for billing.
            `
        },
        tables: {
            title: 'Tables',
            content: `
                <strong>Table Management</strong><br>
                • View all tables with status (Active, Occupied, Billing, Disabled).<br>
                • Assign QR codes to tables for customer ordering.<br>
                • Enable/disable tables.<br>
                • View table sessions and active orders.<br>
                • Monitor rider assignments per table.
            `
        },
        payments: {
            title: 'Payments',
            content: `
                <strong>Payment Management</strong><br>
                • View all payment records across all restaurants.<br>
                • Filter by date range, restaurant, or payment status.<br>
                • View usage statistics and revenue per plan.<br>
                • Export payment reports.<br>
                • Record payments manually for each outlet.
            `
        },
        riderAnalytics: {
            title: 'Rider Analytics',
            content: `
                <strong>Rider Analytics</strong><br>
                • View rider performance metrics: deliveries completed, average delivery time, ratings.<br>
                • Track rider earnings and commission.<br>
                • View rider activity trends over time.<br>
                • Export rider performance reports.
            `
        },
        inventory: {
            title: 'Inventory',
            content: `
                <strong>Inventory Management</strong><br>
                • Track dish ingredients and stock levels.<br>
                • Receive low stock alerts.<br>
                • Manage ingredient usage across dishes.<br>
                • View inventory valuation and usage trends.
            `
        },
        promotions: {
            title: 'Promotions',
            content: `
                <strong>Promotion Management</strong><br>
                • Create promotional campaigns for restaurants.<br>
                • Set promo codes, discount types, and values.<br>
                • Track promotion usage and effectiveness.<br>
                • Schedule promotions with start and end dates.<br>
                • Manage promotional budget allocation.
            `
        },
        discounts: {
            title: 'Discounts',
            content: `
                <strong>Discount Management</strong><br>
                • Create discount types: Global, Category, First Order, Coupon.<br>
                • Set discount percentage or fixed amount.<br>
                • Set validity dates and usage limits.<br>
                • <strong>Happy-hour window (Schedule step)</strong>: pick days of the week and a start→end time (IST) to make the discount apply only during those hours — perfect for off-peak offers like "15% off Mon–Fri 3–5 PM". Leave empty to keep the discount valid at all times. The window is end-exclusive: an 18:00–20:00 window ends exactly at 20:00.<br>
                • Scheduled coupons tell customers "not valid at this time — check its scheduled hours" when tried outside the window (QR menu, WhatsApp and POS all honor the same window).<br>
                • Track discount usage and revenue impact.<br>
                • Link discounts to combos via coupon codes.
            `
        },
        'staff-management': {
            title: 'Staff Management',
            content: `
                <strong>Staff Management</strong><br>
                • Manage restaurant staff (admins, managers, cashiers, waiters).<br>
                • Assign roles and permissions.<br>
                • Track staff performance and activity.<br>
                • Manage staff schedules and availability.
            `
        },
        settings: {
            title: 'Settings',
            content: `
                <strong>Restaurant Settings</strong><br>
                • Configure outlet settings (name, currency, tax, service charge).<br>
                • Configure dish categories.<br>
                • Manage billing plans and subscriptions.<br>
                • Configure delivery settings.<br>
                • Manage restaurant contact information.
            `
        },
        catalog: {
            title: 'Menu Catalog',
            content: `
                <strong>Menu Catalog Management</strong><br>
                • Manage dishes: add, edit, delete menu items.<br>
                • Manage categories: create, edit, delete dish categories.<br>
                • Upload dish images and set prices.<br>
                • Manage dish availability (in stock/out of stock).<br>
                • Link dishes to categories for menu organization.
            `
        },
        menu: {
            title: 'Menu Management',
            content: `
                <strong>Menu Management</strong><br>
                • View and manage all dishes across categories.<br>
                • Add, edit, or delete menu items.<br>
                • Manage dish categories and organization.<br>
                • Track dish prices and availability.
            `
        },
        orders: {
            title: 'Orders',
            content: `
                <strong>Order Management</strong><br>
                • View all customer orders with status, totals, and timestamps.<br>
                • Use filters to search by date, status, or customer name.<br>
                • Click an order to view detailed items and customer information.<br>
                • Change order status (Placed, Preparing, Ready, Served, Cancelled).<br>
                • Orders are auto-attached to the active session for billing.
            `
        },
        tables: {
            title: 'Table Management',
            content: `
                <strong>Table Management</strong><br>
                • View all tables with status (Active, Occupied, Billing, Disabled).<br>
                • Assign QR codes to tables for customer ordering.<br>
                • Enable/disable tables.<br>
                • View table sessions and active orders.<br>
                • Monitor rider assignments per table.
            `
        },
        riders: {
            title: 'Rider Management',
            content: `
                <strong>Rider Management</strong><br>
                • Manage delivery riders: add, edit, delete riders.<br>
                • View rider performance: deliveries completed, ratings.<br>
                • Track rider availability and delivery assignments.<br>
                • Manage rider earnings and payouts.
            `
        },
        customers: {
            title: 'Customer Management',
            content: `
                <strong>Customer Management</strong><br>
                • View all customers with order history.<br>
                • Track customer orders and loyalty.<br>
                • Manage customer profiles and contact information.<br>
                • Track customer lifetime value and order frequency.
            `
        },
        chat: {
            title: 'Chat',
            content: `
                <strong>Customer Chat</strong><br>
                • View and reply to customer messages.<br>
                • Track conversation history.<br>
                • Respond to customer inquiries promptly.<br>
                • Track conversation status (open, resolved).
            `
        },
        reports: {
            title: 'Reports',
            content: `
                <strong>Reports</strong><br>
                • <strong>Revenue subtab</strong>: sales by day/item/payment method, tax summary, top customers — with Excel and PDF exports.<br>
                • <strong>Reports subtab (report runner)</strong>: pick any report from the groups (Sales, Tax, Customers, Staff, Operations, Inventory), set a date range, and Generate. The table always matches the live database.<br>
                • <strong>Exports</strong>: CSV opens in Excel with raw numbers; <strong>Excel</strong> gives a styled workbook (branded header, frozen title rows, auto-fit columns, money formatted); <strong>Print</strong> opens a clean print/PDF view — wide reports switch to landscape automatically.<br>
                • Revenue-bearing reports and export buttons are hidden from roles below manager.<br>
                • Export files are named <code>report-key_from_to.ext</code> so they sort neatly in a folder.
            `
        },
        riderAnalytics: {
            title: 'Rider Analytics',
            content: `
                <strong>Rider Analytics</strong><br>
                • View rider performance metrics: deliveries completed, average delivery time, ratings.<br>
                • Track rider earnings and commission.<br>
                • View rider activity trends over time.<br>
                • Export rider performance reports.
            `
        },
        inventory: {
            title: 'Inventory Management',
            content: `
                <strong>Inventory Management</strong><br>
                • Track dish ingredients and stock levels.<br>
                • Receive low stock alerts.<br>
                • Manage ingredient usage across dishes.<br>
                • View inventory valuation and usage trends.
            `
        },
        feedback: {
            title: 'Customer Feedback',
            content: `
                <strong>Customer Feedback</strong><br>
                • View customer feedback and ratings.<br>
                • Track feedback trends over time.<br>
                • Respond to customer feedback.<br>
                • Use feedback to improve service quality.
            `
        },
        walkin: {
            title: 'Walk-in Orders',
            content: `
                <strong>Walk-in Order Management</strong><br>
                • Manage walk-in customer orders (POS).<br>
                • Create orders for walk-in customers.<br>
                • Track walk-in order status.<br>
                • Link walk-in orders to tables for billing.
            `
        },
        menu: {
            title: 'Menu Management',
            content: `
                <strong>Menu Management</strong><br>
                • View and manage all dishes across categories.<br>
                • Add, edit, delete menu items.<br>
                • Manage dish categories and organization.<br>
                • Track dish prices and availability.
            `
        },
        notifications: {
            title: 'Notifications',
            content: `
                <strong>Notification Management</strong><br>
                • View and manage customer notifications.<br>
                • Send promotional notifications.<br>
                • Track notification delivery status.<br>
                • Manage notification preferences.
            `
        },
        liveTracker: {
            title: 'Live Tracker',
            content: `
                <strong>Live Tracker</strong><br>
                • Track orders in real-time.<br>
                • View rider location and delivery status.<br>
                • Monitor order preparation status.<br>
                • Notify customers of order status changes.
            `
        },
        payments: {
            title: 'Payments',
            content: `
                <strong>Payment Management</strong><br>
                • View all payment records across all restaurants.<br>
                • Filter by date range, restaurant, or payment status.<br>
                • View usage statistics and revenue per plan.<br>
                • Export payment reports.<br>
                • Record payments for each outlet.
            `
        },
        feedback: {
            title: 'Customer Feedback',
            content: `
                <strong>Customer Feedback</strong><br>
                • View customer feedback and ratings.<br>
                • Track feedback trends over time.<br>
                • Respond to customer feedback.<br>
                • Use feedback to improve service quality.
            `
        },
        costs: {
            title: 'Costs',
            content: `
                <strong>Cost Management</strong><br>
                • Track restaurant costs and expenses.<br>
                • View cost breakdown by category.<br>
                • Analyze cost trends over time.<br>
                • Manage cost centers and budgets.
            `
        },
        expenses: {
            title: 'Expenses',
            content: `
                <strong>Expense Management</strong><br>
                • Track restaurant expenses.<br>
                • Categorize expenses by type.<br>
                • View expense trends over time.<br>
                • Manage expense approvals and reimbursements.
            `
        },
        dashboard: {
            title: 'Dashboard',
            content: `
                <strong>Dashboard Overview</strong><br>
                • View key performance indicators (KPIs) at a glance.<br>
                • View order statistics, revenue, and customer metrics.<br>
                • Track business performance over time.<br>
                • Quick access to key management functions.
            `
        }
    };

    const data = manuals[tabId] || { title: 'User Manual', content: '<p>No specific help available for this section.</p>' };
    document.getElementById('umTitle').textContent = data.title;
    document.getElementById('umContent').innerHTML = data.content;
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
};
