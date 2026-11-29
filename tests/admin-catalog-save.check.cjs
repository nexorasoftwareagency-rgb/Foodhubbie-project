// Static guard for the Admin CATALOG SAVE paths (Menu / Categories / Combos).
//
// Three save paths were broken for three weeks (2026-11-09 -> 2026-11-30) and
// nothing caught them, because the only browser guard drove the "+ New
// category" row inside the Add Dish modal, never the drawer's own save:
//
//   1. addCategory() read `order` and `addons` AFTER the write, so the
//      payload touched them inside their temporal dead zone and every Add
//      Category threw "Cannot access 'order' before initialization".
//   2. saveDish() referenced a button id that does not exist (`btnDishSave`
//      vs the markup's `saveDishBtn`) and a `dishesRef` that was no longer
//      declared, and it only wrote the record when a photo was picked - so a
//      dish added WITHOUT a photo was silently never saved and the size
//      variants / add-ons / veg flag were dropped.
//   3. The combo wizard declared `comboIdLocal` inside the `if (draft.file)`
//      block and read it below it, so saving a combo without a photo threw
//      "comboIdLocal is not defined".
//
// This guard is dependency-free (it only reads the source) so it can run in
// CI, and it pins the STRUCTURE of each fix: the declaration order, the
// button id, the fields the payload must carry and the "delete the old
// object only after the new one landed" rule.
//
//   node tests/admin-catalog-save.check.cjs
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = process.env.CATALOG_FILE || path.join(ROOT, 'Admin/js/features/catalog.js');
const HTML_FILE = process.env.CATALOG_HTML || path.join(ROOT, 'Admin/index.html');

const src = fs.readFileSync(FILE, 'utf8');
const html = fs.readFileSync(HTML_FILE, 'utf8');

let passed = 0;
function ok(msg) { passed++; console.log('  ok  ' + msg); }
function assert(cond, msg) {
    if (!cond) { console.error('FAILED: ' + msg); process.exit(1); }
    ok(msg);
}

/** Slice a top-level `export ... function name(` block out of the source. */
function fnBody(name) {
    const re = new RegExp('(?:export\\s+)?(?:async\\s+)?function\\s+' + name + '\\s*\\(');
    const m = re.exec(src);
    assert(!!m, 'the source still has a ' + name + '() function');
    const start = m.index;
    const rest = src.slice(start + 1);
    const next = rest.search(/\nexport\s+(?:async\s+)?function\s/);
    return next < 0 ? src.slice(start) : src.slice(start, start + 1 + next);
}

console.log('admin-catalog-save: the Menu / Categories / Combos save paths');

// ---- 1. addCategory: the fields are read BEFORE the write ----------------
const cat = fnBody('addCategory');
const iAddons = cat.indexOf('const addons = {}');
const iOrder = cat.indexOf('const order = parseInt');
const iPush = cat.indexOf("await push(Outlet.ref('categories')");
assert(iAddons > 0 && iOrder > 0 && iPush > 0, 'addCategory reads the add-ons, the order and pushes');
assert(iAddons < iPush,
    'addCategory must read the category add-ons BEFORE the write (they used to be read after it, inside their temporal dead zone)');
assert(iOrder < iPush,
    'addCategory must read the sort order BEFORE the write (same temporal-dead-zone bug)');
ok('addCategory collects the add-ons and the sort order before it writes');

// ---- 2. saveDish: the button, the ref and the payload -------------------
const dish = fnBody('saveDish');
assert(!/btnDishSave/.test(dish),
    'saveDish must not use the button id "btnDishSave" (the markup has "saveDishBtn", so it threw on every save)');
assert(/getElementById\('saveDishBtn'\)/.test(dish),
    'saveDish must find the real Save button (saveDishBtn)');
assert(/const dishesRef = Outlet\.ref\('dishes'\)/.test(dish),
    'saveDish must declare its own dishes reference (it used to be removed, so every save threw)');
assert(/sizes:\s*Object\.keys\(sizes\)\.length/.test(dish),
    'the dish payload must carry the size variants');
assert(/addons:\s*Object\.keys\(addons\)\.length/.test(dish),
    'the dish payload must carry the add-ons');
assert(/veg:\s*document\.getElementById\('dishVeg'\)/.test(dish),
    'the dish payload must carry the veg flag');
assert(!/if \(file\) \{[\s\S]{0,900}?await push\(dishesRef/.test(dish),
    'the dish record must NOT be written only when a photo was picked (a dish without a photo was never saved)');
assert(dish.indexOf('await push(dishesRef, data)') > 0,
    'the dish record must be pushed with the whole payload');
ok('saveDish writes the whole dish record, with or without a photo');

const iUpload = dish.indexOf('await uploadImage(');
const iDelete = dish.indexOf('deleteImage(');
assert(iUpload > 0 && iDelete > iUpload,
    'the old image must be deleted only AFTER the new upload landed (the other order loses the photo on a failed upload)');
ok('the old photo is deleted only after the new one landed');

// ---- 3. the combo wizard: comboIdLocal is in scope -----------------------
const iComboDecl = src.indexOf('let comboIdLocal = comboId;');
const iComboFile = src.indexOf('if (draft.file) {', iComboDecl - 4000 > 0 ? iComboDecl - 4000 : 0);
assert(iComboDecl > 0, 'the combo wizard declares comboIdLocal');
assert(iComboFile > 0 && iComboFile > iComboDecl,
    'comboIdLocal must be declared BEFORE the `if (draft.file)` block (it used to be declared inside it and read below it)');
const iComboUpload = src.indexOf('await uploadImage(draft.file');
const iComboDelete = src.indexOf('deleteImage(combo.image)', iComboUpload);
assert(iComboUpload > 0 && iComboDelete > iComboUpload,
    'the old combo photo must be deleted only after the new upload landed');
ok('the combo wizard keeps comboIdLocal in scope and deletes the old photo last');

// ---- 4. the markup really has the button the code uses ------------------
assert(/id="saveDishBtn"/.test(html), 'the markup has the Save Dish button (saveDishBtn)');
assert(!/id="btnDishSave"/.test(html), 'the markup has no stale "btnDishSave" id');
ok('the markup and the code agree on the Save Dish button');

console.log('admin-catalog-save: ' + passed + ' checks passed');
