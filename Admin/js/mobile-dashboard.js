// Mirror the sidebar's role and feature decisions. All navigation goes
// through the existing switchTab handler, including plan and setup gates.
const quick = document.getElementById('fhQuick');
const more = document.getElementById('mobileMoreBtn');
const sheet = document.getElementById('fhModules');
const search = document.getElementById('fhModuleSearch');
const list = document.getElementById('fhModuleList');
const source = id => document.querySelector('#menu-' + id + ' .nav-btn[data-tab]');
const available = button => button && !button.disabled &&
    !button.closest('[hidden], .hidden') && button.closest('li').style.display !== 'none';

export function syncMobileActions(canAccess) {
    if (!quick) return;
    const home = canAccess('dashboard');
    const kitchen = document.getElementById('fhKitchenFallback');
    if (kitchen.hidden !== home) kitchen.hidden = home;
    const badge = document.getElementById('badge-live-mobile');
    const target = home ? quick.querySelector('[data-shortcut="live"] .nav-icon') : kitchen.querySelector('.nav-icon');
    if (badge && target && badge.parentElement !== target) target.append(badge);
    let count = 0;
    for (const item of quick.querySelectorAll('[data-shortcut]')) {
        const button = source(item.dataset.shortcut);
        const tab = button?.dataset.tab;
        const hide = !home || !available(button) || !canAccess(tab);
        if (item.hidden !== hide) item.hidden = hide;
        if (!item.hidden) {
            if (item.dataset.tab !== tab) item.dataset.tab = tab;
            count++;
        }
    }
    if (quick.hidden !== !count) quick.hidden = !count;
}

function filterModules() {
    const term = search.value.toLowerCase().trim();
    let visible = 0;
    for (const group of list.children) {
        let matches = 0;
        for (const button of group.querySelectorAll('button')) {
            button.hidden = !button.dataset.search.includes(term);
            if (!button.hidden) matches++;
        }
        group.hidden = !matches;
        visible += matches;
    }
    document.getElementById('fhNoModules').hidden = visible > 0;
}

function openModules() {
    list.replaceChildren();
    let group;
    for (const li of document.querySelectorAll('#sidebarNav .nav-list > li')) {
        if (li.classList.contains('nav-group-label')) {
            group = document.createElement('section');
            const heading = document.createElement('h3');
            heading.textContent = li.textContent.trim();
            group.append(heading);
            list.append(group);
            continue;
        }
        const original = li.querySelector('.nav-btn[data-tab]');
        if (!group || !available(original)) continue;
        const button = document.createElement('button');
        button.type = 'button';
        const tab = original.dataset.tab;
        const name = original.querySelector('span')?.textContent.trim() || tab;
        button.dataset.search = [name, tab, li.title, group.firstChild.textContent,
            tab === 'live' ? 'kds' : '', tab === 'walkin' ? 'pos billing' : ''].join(' ').toLowerCase();
        const icon = original.querySelector('svg');
        if (icon) button.append(icon.cloneNode(true));
        button.append(tab === 'walkin' ? 'POS' : name);
        if (li.classList.contains('active')) button.setAttribute('aria-current', 'page');
        button.onclick = () => {
            sheet.close();
            if (available(original)) original.click();
        };
        group.append(button);
    }
    search.value = '';
    filterModules();
    list.scrollTop = 0;
    sheet.showModal();
}

if (sheet && more && typeof sheet.showModal === 'function') {
    more.addEventListener('click', event => {
        event.stopPropagation();
        openModules();
    });
    search.addEventListener('input', filterModules);
    sheet.querySelector('button').onclick = () => sheet.close();
    sheet.onclick = event => { if (event.target === sheet) sheet.close(); };
    sheet.onclose = () => more.focus({ preventScroll: true });
    window.addEventListener('hashchange', () => sheet.close());
    matchMedia('(max-width: 1024px)').addEventListener('change', () => sheet.close());
}
