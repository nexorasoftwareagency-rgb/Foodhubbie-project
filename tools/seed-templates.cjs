// Seeds platform-level onboarding templates under appTemplates (plan C1).
// Templates are what "Start from a template" on the Add Restaurant form
// applies: settings/categories/delivery/tax/bot defaults for a new outlet.
// The dashboard only reads this node; it never creates templates itself.
const admin = require('../bot/node_modules/firebase-admin');
const serviceAccount = require('../bot/service-account.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: 'https://foodhubbie-10-default-rtdb.firebaseio.com'
});

const db = admin.database();

// Default status update images (hosted on Firebase Hosting assets)
// These are used as fallbacks when no custom image is set.
//
// The URLs must point at files that ACTUALLY EXIST in the repo-root assets/
// folder (the publish root of foodhubbie-assets.web.app). They used to point
// at /images/status/*.jpg - a path that has never existed in that folder, so
// every default was a 404 and every new restaurant inherited five broken
// WhatsApp image links. The banners live at /bot/img*.jpg.
//
// There is no "placed" banner: bot/index.js already falls back to
// imgConfirmed for a newly placed order (imgPlaced || imgConfirmed), so the
// template leaves the key out rather than inventing a URL.
const DEFAULT_STATUS_IMAGES = {
  imgConfirmed: 'https://foodhubbie-assets.web.app/bot/imgConfirmed.jpg',
  imgReady: 'https://foodhubbie-assets.web.app/bot/imgReady.jpg',
  imgOut: 'https://foodhubbie-assets.web.app/bot/imgOut.jpg',
  imgDelivered: 'https://foodhubbie-assets.web.app/bot/imgDelivered.jpg',
};

const templates = {
  pizza: {
    name: 'Pizza restaurant',
    description: 'Dine-in + delivery pizza outlet with category skeleton and delivery slabs.',
    defaults: {
      settings: {
        Store: {
          orderPrefix: 'PZ',
          customerMenuBgImage: null,
        },
        Delivery: {
          enabled: true,
          slabs: [
            { upToKm: 3, fee: 30 },
            { upToKm: 6, fee: 50 },
            { upToKm: 10, fee: 80 },
          ],
        },
        Tax: { enabled: true, name: 'GST', percent: 5 },
        Hours: { open: '11:00', close: '23:00' },
      },
      categories: {
        starters: { name: 'Starters', order: 1 },
        pizzas: { name: 'Pizzas', order: 2 },
        beverages: { name: 'Beverages', order: 3 },
        desserts: { name: 'Desserts', order: 4 },
      },
      // Dishes reference categories by NAME (the apps match d.category against
      // category.name). Fixed keys are fine — the admin's dish id is cosmetic.
      dishes: {
        d1: { name: 'Garlic Breadsticks', category: 'Starters', price: 99, stock: true, order: 1 },
        d2: { name: 'Cheesy Garlic Bread', category: 'Starters', price: 129, stock: true, order: 2 },
        d3: { name: 'Chicken Wings (6 pcs)', category: 'Starters', price: 199, stock: true, order: 3 },
        d4: { name: 'Margherita Pizza', category: 'Pizzas', price: 149, stock: true, order: 1, sizes: { Small: 149, Medium: 249, Large: 349 } },
        d5: { name: 'Pepperoni Pizza', category: 'Pizzas', price: 249, stock: true, order: 2, sizes: { Small: 249, Medium: 349, Large: 449 } },
        d6: { name: 'Farmhouse Pizza', category: 'Pizzas', price: 299, stock: true, order: 3, sizes: { Small: 299, Medium: 399, Large: 499 } },
        d7: { name: 'BBQ Chicken Pizza', category: 'Pizzas', price: 329, stock: true, order: 4, sizes: { Small: 329, Medium: 429, Large: 529 } },
        d8: { name: 'Cola', category: 'Beverages', price: 60, stock: true, order: 1 },
        d9: { name: 'Fresh Lime Soda', category: 'Beverages', price: 70, stock: true, order: 2 },
        d10: { name: 'Chocolate Brownie', category: 'Desserts', price: 149, stock: true, order: 1 },
        d11: { name: 'Choco Lava Cake', category: 'Desserts', price: 179, stock: true, order: 2 },
      },
      bot: { transport: 'baileys', ...DEFAULT_STATUS_IMAGES },
    },
  },
  cake: {
    name: 'Cake shop',
    description: 'Custom cakes + delivery outlet.',
    defaults: {
      settings: {
        Store: { orderPrefix: 'CK' },
        Delivery: { enabled: true, slabs: [{ upToKm: 5, fee: 60 }] },
        Tax: { enabled: true, name: 'GST', percent: 18 },
        Hours: { open: '10:00', close: '21:00' },
      },
      categories: {
        cakes: { name: 'Cakes', order: 1 },
        cupcakes: { name: 'Cupcakes', order: 2 },
      },
      bot: { transport: 'baileys', ...DEFAULT_STATUS_IMAGES },
    },
  },
  kitchen: {
    name: 'Cloud kitchen',
    description: 'Delivery-first kitchen, minimal categories.',
    defaults: {
      settings: {
        Store: { orderPrefix: 'CK' },
        Delivery: { enabled: true, slabs: [{ upToKm: 4, fee: 40 }] },
        Tax: { enabled: true, name: 'GST', percent: 5 },
        Hours: { open: '12:00', close: '23:30' },
      },
      categories: {
        mains: { name: 'Mains', order: 1 },
        snacks: { name: 'Snacks', order: 2 },
      },
      bot: { transport: 'baileys', ...DEFAULT_STATUS_IMAGES },
    },
  },
};

// Starter WhatsApp message-template library (plan C3). These are ready-to-
// create Meta templates a restaurant can install on its WABA with one click
// (via the profile "Message templates" card). Category is Meta's category
// name; body uses {{1}} placeholders where needed.
const whatsappTemplates = {
  order_confirmed: {
    name: 'order_confirmed',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, your order #{{2}} at {{3}} has been confirmed. Estimated delivery: {{4}}. Thank you for ordering!',
    explanation: 'Confirms a placed order and sets delivery expectations for the customer.',
    useCase: 'Send automatically right after a customer places an order, to acknowledge receipt and tell them when to expect it.',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Order number', '{{3}}': 'Restaurant name', '{{4}}': 'Estimated delivery time' },
  },
  order_delivered: {
    name: 'order_delivered',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, your order #{{2}} from {{3}} has been delivered. Enjoy! We hope to serve you again soon.',
    explanation: 'Notifies the customer that their order has been delivered.',
    useCase: 'Send when a rider marks an order as delivered, to close the loop and invite a repeat order.',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Order number', '{{3}}': 'Restaurant name' },
  },
  order_ready: {
    name: 'order_ready',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, your order #{{2}} is ready for pickup at {{3}}. See you soon!',
    explanation: 'Tells the customer their pickup order is ready.',
    useCase: 'Send when a pickup order is prepared, so the customer knows it is safe to come collect it.',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Order number', '{{3}}': 'Restaurant name' },
  },
  promo_offer: {
    name: 'promo_offer',
    category: 'MARKETING',
    language: 'en',
    body: 'Hi {{1}}, enjoy {{2}} off your next order at {{3}}! Use code {{4}} before {{5}}. Order now!',
    explanation: 'A promotional discount offer that drives a repeat order.',
    useCase: 'Send outside the customer-service window to promote a discount code. Marketing templates require Meta approval before they can be sent.',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Discount amount', '{{3}}': 'Restaurant name', '{{4}}': 'Promo code', '{{5}}': 'Offer expiry' },
  },
  feedback_request: {
    name: 'feedback_request',
    category: 'UTILITY',
    language: 'en',
    body: 'Hi {{1}}, thank you for your recent order from {{2}}. How was your experience? Reply with a rating from 1 to 5.',
    explanation: 'Collects a quick customer satisfaction rating after an order.',
    useCase: 'Send after a delivered order to gather a 1–5 rating for quality tracking and follow-up on low scores.',
    variables: { '{{1}}': 'Customer name', '{{2}}': 'Restaurant name' },
  },
  // Hinglish promo shells (created live on the Foodhubbie WABA 2026-10-17).
  // Romanized Hinglish is submitted as language 'en'; 'hi' is Devanagari.
  // Each carries a single {{1}} slot — the restaurant's actual offer text.
  promo_hinglish_offer: {
    name: 'promo_hinglish_offer',
    category: 'MARKETING',
    language: 'en',
    body: '🍕 *Khaas Offer!* 🍕\n\n{{1}}\n\n_Order ke liye yahin reply karein ya QR scan karein! 🍕_',
    explanation: 'Hinglish offer shell — the campaign message goes into the {{1}} slot.',
    useCase: 'Promote any offer outside the 24h window; write the actual offer text into {{1}}.',
    variables: { '{{1}}': 'Promo message' },
  },
  promo_hinglish_discount: {
    name: 'promo_hinglish_discount',
    category: 'MARKETING',
    language: 'en',
    body: '🎉 *Sirf Aapke Liye!* 🎉\n\n{{1}}\n\n_Yeh offer limited time ke liye hai — jaldi order karein! 🍕_',
    explanation: 'Hinglish discount shell with urgency framing.',
    useCase: 'Time-limited discounts or coupon drops; the code/details go into {{1}}.',
    variables: { '{{1}}': 'Promo message' },
  },
  promo_hinglish_festive: {
    name: 'promo_hinglish_festive',
    category: 'MARKETING',
    language: 'en',
    body: '✨ *Tyohaar Special!* ✨\n\n{{1}}\n\n_Is tyohaar ko tasty banayein — order abhi karein! 🍕_',
    explanation: 'Hinglish festive/seasonal shell for holiday campaigns.',
    useCase: 'Diwali/Holi/festival combos and seasonal offers; the offer text goes into {{1}}.',
    variables: { '{{1}}': 'Promo message' },
  },
  promo_hinglish_winback: {
    name: 'promo_hinglish_winback',
    category: 'MARKETING',
    language: 'en',
    body: '💚 *Aapko Miss Kar Rahe Hain!* 💚\n\n{{1}}\n\n_Wapas aa jao — aapke liye ek special surprise ready hai! 🍕_',
    explanation: 'Hinglish win-back shell for lapsed customers.',
    useCase: 'Re-engage customers who have not ordered in a while; the comeback offer goes into {{1}}.',
    variables: { '{{1}}': 'Promo message' },
  },
};

module.exports = { templates, whatsappTemplates };

if (require.main !== module) return;

(async () => {
  const updates = {};
  for (const [key, tpl] of Object.entries(templates)) {
    updates[`appTemplates/${key}`] = { ...tpl, updatedAt: admin.database.ServerValue.TIMESTAMP };
  }
  updates['appTemplates/whatsappTemplates'] = {
    name: 'WhatsApp message template library',
    description: 'Starter set of pre-approved-able WhatsApp message templates.',
    templates: whatsappTemplates,
    updatedAt: admin.database.ServerValue.TIMESTAMP,
  };
  await db.ref().update(updates);
  console.log('Seeded appTemplates:', Object.keys(templates).join(', ') + ' + whatsappTemplates');
  const snap = await db.ref('appTemplates').get();
  console.log('Verification readback keys:', Object.keys(snap.val() || {}).join(', '));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });