// Admin mobile shell guard (static source contract).
//   node tests/admin-mobile-shell.check.cjs
//
// The phone shell had three defects that a source-level rule can pin, all
// found by a phone-browser agent on the public demo:
//
//   1. THE TAB TITLE WAS CLIPPED. The fixed 60px header holds the tab title
//      plus the role chip; "Admin - Demo Dashboard" wrapped to 3 lines in an
//      84px column, so the vertically-centred block grew to 70px and the
//      title was pushed 5px ABOVE the viewport. Every screen showed half a
//      title. The chip (the secondary element) must truncate, not wrap.
//   2. THE BOTTOM-NAV LABELS OVERLAPPED AND ONE ITEM HUNG BELOW THE NAV.
//      The global mobile "button { padding: 10px 16px }" rule gave every nav
//      item 32px of horizontal padding - 6 items x 32px = 192px of the 300px
//      rail - so the flex row shrank every item below its own label and the
//      text overlapped ("DashboardOrders") or wrapped ("Walk-in" on 2 lines).
//      And "overflow: hidden" on the label (needed for an ellipsis) lets a
//      flex item shrink to ZERO, which is what silently squeezed the text.
//   3. THE COUNT BADGE HAD NO CSS AT ALL. `.mobile-count-badge` appeared only
//      in the markup, so it rendered as a bare digit in the nav flow ("Kitchen
//      3") and made that item 78px tall - 13px taller than the 65px nav.
//
// The geometry is proved for real in tests/admin-mobile-shell.browser.mjs;
// this file pins the source so the rules cannot silently regress.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const CSS = read('Admin/mobile-overrides.css');
const HTML = read('Admin/index.html');
const SW = read('Admin/sw.js');

let n = 0;
let failed = 0;
const ok = (cond, msg) => {
    if (cond) { n++; console.log('PASS ' + n + ' - ' + msg); }
    else { failed++; console.log('FAIL ' + n + ' - ' + msg); }
};

// Pull the rule block for a selector out of the stylesheet (the file is
// plain CSS, so a brace walk is enough and keeps this guard dependency-free).
function ruleFor(selector) {
    const re = new RegExp('([{},]|^)\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'gm');
    const out = [];
    let m;
    while ((m = re.exec(CSS)) !== null) out.push(m[2]);
    return out.join('\n');
}

const norm = (s) => s.replace(/\s+/g, ' ');

// ---------------------------------------------------------------------------
// 1. the mobile header
// ---------------------------------------------------------------------------
const centre = ruleFor('.mobile-header-center');
ok(/min-width:\s*0/.test(centre), 'the header centre can shrink (min-width: 0)');
ok(/flex:\s*1 1 auto/.test(centre), 'the header centre takes the FREE space (flex: 1 1 auto) instead of demanding it');
ok(/width:\s*0/.test(centre), 'the header centre has a zero flex base, so the title wins the free space');
ok(/text-align:\s*center/.test(centre), 'the header title is centred in its column');

const titleRule = ruleFor('#mobileTabTitle');
ok(/white-space:\s*nowrap/.test(titleRule), 'the tab title never wraps');
ok(/overflow:\s*hidden/.test(titleRule) && /text-overflow:\s*ellipsis/.test(titleRule),
    'the tab title truncates with an ellipsis instead of wrapping');

const roleRule = ruleFor('#mobileRoleDisplay');
ok(/white-space:\s*nowrap/.test(roleRule), 'the role chip never wraps (it was the 3-line culprit)');
ok(/overflow:\s*hidden/.test(roleRule) && /text-overflow:\s*ellipsis/.test(roleRule),
    'the role chip truncates with an ellipsis');
ok(/width:\s*100%/.test(roleRule), 'the role chip fills the column instead of widening it');

const outletBadge = ruleFor('#mobileOutletBadge');
ok(/max-width:\s*30vw/.test(outletBadge), 'the outlet badge is capped (30vw) - it was a 143px pill that ate the header');
ok(/text-overflow:\s*ellipsis/.test(outletBadge), 'the outlet badge truncates with an ellipsis');

// ---------------------------------------------------------------------------
// 2. the bottom nav
// ---------------------------------------------------------------------------
const navItem = ruleFor('.bottom-nav .nav-item');
ok(/flex:\s*0 1 auto/.test(navItem), 'nav items are sized to their content (flex: 0 1 auto), not 6 equal slices');
ok(/min-width:\s*44px/.test(navItem), 'nav items keep the 44px tap-target floor');
ok(/padding-left:\s*2px/.test(navItem) && /padding-right:\s*2px/.test(navItem),
    'nav items drop the global 32px button padding (6 x 32px did not fit in a 300px rail)');

const navLabel = ruleFor('.bottom-nav .nav-item > span:not(.nav-icon):not(.mobile-count-badge)');
ok(/white-space:\s*nowrap/.test(navLabel), 'nav labels stay on one line');
ok(!/overflow:\s*hidden/.test(navLabel),
    'nav labels have NO overflow:hidden - that let the flex item shrink to zero and silently clipped the text');

const badgeRule = ruleFor('.mobile-count-badge');
ok(/position:\s*absolute/.test(badgeRule), 'the count badge is out of the nav flow (position: absolute)');
ok(/top:\s*-8px/.test(badgeRule) && /right:\s*-12px/.test(badgeRule), 'the count badge hangs on the icon corner');
// The badge holds a 12px digit (the batch-29 type floor), so a 16px pill
// clipped the number - it is 18px with a 9px radius now.
ok(/min-width:\s*18px/.test(badgeRule) && /border-radius:\s*9px/.test(badgeRule) && /height:\s*18px/.test(badgeRule),
    'the count badge is an 18px pill (it has to hold a 12px digit)');

const navIcon = ruleFor('.bottom-nav .nav-icon');
ok(/position:\s*relative/.test(navIcon), 'the icon wrapper is the badge positioning context');

// The markup must carry the wrapper, and the badge must live INSIDE it.
const navStart = HTML.indexOf('<nav class="bottom-nav');
const navEnd = HTML.indexOf('</nav>', navStart);
const navBlock = navStart === -1 ? '' : HTML.slice(navStart, navEnd);
ok(/<span class="nav-icon"><i data-lucide="chef-hat"><\/i><span id="badge-live-mobile"/.test(navBlock),
    'the Kitchen badge sits inside the .nav-icon wrapper');
ok(/<span class="nav-icon"><i data-lucide="layout-grid"><\/i><span id="badge-tables-mobile"/.test(navBlock),
    'the Tables badge sits inside the .nav-icon wrapper');
ok(!/<span>[^<]*<\/span>\s*<span id="badge-/.test(navBlock),
    'no count badge is left as a loose sibling of the label');
const iconWrappers = (navBlock.match(/class="nav-icon"/g) || []).length;
ok(iconWrappers === 2, 'exactly the two badge-bearing nav items carry a .nav-icon wrapper (' + iconWrappers + ')');

// ---------------------------------------------------------------------------
// 3. the served-file rule: the CSS version in the page == the SW precache,
//    and the shell was bumped for the change.
// ---------------------------------------------------------------------------
const cssVersion = (HTML.match(/mobile-overrides\.css\?v=([\d.]+)/) || [])[1];
const swVersion = (SW.match(/mobile-overrides\.css\?v=([\d.]+)/) || [])[1];
ok(!!cssVersion && cssVersion === swVersion,
    'index.html and sw.js request the same mobile-overrides.css version (' + cssVersion + ' / ' + swVersion + ')');
const shell = (SW.match(/CACHE_NAME\s*=\s*'([^']+)'/) || [])[1];
ok(!!shell && shell !== 'foodhubbie-erp-shell-v5.12.80',
    'the Admin shell cache was bumped for the mobile-shell change (' + shell + ')');
ok(/chat\.css\?v=5\.3\.36/.test(SW), 'the chat.css precache version is untouched by this change');

console.log('\nadmin-mobile-shell: ' + (failed ? failed + ' FAILED' : n + ' passed'));
process.exit(failed ? 1 : 0);
