// Creates a Mollie payment for an order.
// The price is always re-read from Supabase server-side, never trusted from the client.
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const MOLLIE_API_KEY = process.env.MOLLIE_API_KEY;
  const SITE_URL = process.env.SITE_URL || (event.headers.origin || '');

  try {
    const body = JSON.parse(event.body || '{}');
    const { name, phone, address, notes } = body;
    const email = String(body.email || '').trim().toLowerCase();
    let items = Array.isArray(body.items) ? body.items : (body.productId ? [{productId: body.productId, qty: body.qty}] : []);
    items = items.filter(i => i && i.productId).slice(0, 20);
    if (!items.length || !name || !phone || !address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Ontbrekende gegevens' }) };
    }
    const REMOVED_PRODUCT_IDS = ['astronaut-cream', 'astronaut-red'];
    if (items.some(i => REMOVED_PRODUCT_IDS.includes(i.productId))) {
      return { statusCode: 404, body: JSON.stringify({ error: 'Product niet gevonden' }) };
    }
    const STATIC_PRODUCTS = {
      'gingerbread-cream': { id:'gingerbread-cream', name:'Peperkoekmannetje Kaars – Crème', price:7.99, stock:10 },
      'gingerbread-red': { id:'gingerbread-red', name:'Peperkoekmannetje Kaars – Rood', price:7.99, stock:10 },
      'cadeauset-bloemen': { id:'cadeauset-bloemen', name:'Cadeauset Bloemen – 3 sierkaarsen', price:24.95, stock:10 },
      'cadeauset-feest': { id:'cadeauset-feest', name:'Cadeauset Feest – 3 sierkaarsen', price:24.95, stock:10 },
      'cadeauset-kleurrijk': { id:'cadeauset-kleurrijk', name:'Cadeauset Kleurrijk – 3 sierkaarsen', price:24.95, stock:10 },
      'cadeauset-compleet': { id:'cadeauset-compleet', name:'Compleet Cadeauset – 8 sierkaarsen op wastray', price:37.46, stock:10 },
      'roze-gelkaars': { id:'roze-gelkaars', name:'Roze Gelkaars in Glas', price:9.95, stock:10 },
      'ramadan-kaars': { id:'ramadan-kaars', name:'Ramadan Kaars', price:9.99, stock:5 }
    };
    const headers = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
    let subtotal = 0; const lines = [];
    for (const item of items) {
      const quantity = Math.max(1, parseInt(item.qty, 10) || 1);
      const prodRes = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(item.productId)}&select=*`, { headers });
      const products = await prodRes.json();
      let product = (products && products[0]) || STATIC_PRODUCTS[item.productId];
      const CODE_PRICES = { 'peony-red':9.95, 'peony-turquoise':9.95, 'pumpkin-set':11.95, 'chrysanthemum':9.95, 'party-hat':7.99, 'gingerbread-cream':7.99, 'gingerbread-red':7.99, 'cadeauset-bloemen':24.95, 'cadeauset-feest':24.95, 'cadeauset-kleurrijk':24.95, 'cadeauset-compleet':37.46, 'ramadan-kaars':9.99, 'roze-gelkaars':9.95 }; // code-authoritative prices (2026-12-15 cuts; bundle keeps 25% discount)
      if (product && CODE_PRICES[item.productId] != null) product = { ...product, price: CODE_PRICES[item.productId] };
      if (!product) return { statusCode: 404, body: JSON.stringify({ error: 'Product niet gevonden' }) };
      if (product.stock != null && Number(product.stock) < quantity) return { statusCode: 409, body: JSON.stringify({ error: 'Dit aantal is niet meer beschikbaar.' }) };
      subtotal += Number(product.price) * quantity;
      lines.push({ product, quantity });
    }
    const shipping = subtotal >= 35 ? 0 : 4.95;
    const total = (subtotal + shipping).toFixed(2);
    const orderRows = lines.map((l, idx) => ({
      product_id: l.product.id, product_name: l.product.name, price: l.product.price, qty: l.quantity,
      total: idx === 0 ? total : (Number(l.product.price) * l.quantity).toFixed(2),
      customer_name: name, customer_email: email, phone: phone, address: address,
      notes: 'E-mail: ' + email + (notes ? ' | ' + notes : '') + (lines.length > 1 ? ` [Winkelwagen ${lines.length} producten, verzending €${shipping.toFixed(2)}]` : ''),
      status: 'open'
    }));
    let orderRes = await fetch(`${SUPABASE_URL}/rest/v1/orders`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(orderRows)
    });
    let orderData = await orderRes.json();
    if (!orderRes.ok || !orderData || !orderData.length) {
      // orders table may not have a customer_email column yet; email is also in notes.
      const fallbackRows = orderRows.map(({ customer_email, ...rest }) => rest);
      orderRes = await fetch(`${SUPABASE_URL}/rest/v1/orders`, {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(fallbackRows)
      });
      orderData = await orderRes.json();
    }
    if (!orderData || !orderData.length) return { statusCode: 500, body: JSON.stringify({ error: 'Bestelling kon niet worden aangemaakt' }) };
    const order = orderData[0];
    const orderIds = orderData.map(o => o.id).join(',');
    const description = 'Bestelling: ' + lines.map(l => `${l.product.name} (x${l.quantity})`).join(', ');

    const mollieRes = await fetch('https://api.mollie.com/v2/payments', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${MOLLIE_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: { currency: 'EUR', value: total },
        description: description.slice(0,255),
        redirectUrl: `${SITE_URL}/bedankt.html?order=${order.id}`,
        webhookUrl: `${SITE_URL}/.netlify/functions/mollie-webhook`,
        metadata: { orderId: order.id, orderIds: orderIds }
      })
    });
    const molliePayment = await mollieRes.json();

    if (!molliePayment || !molliePayment._links) {
      return { statusCode: 500, body: JSON.stringify({ error: 'Mollie-betaling kon niet worden aangemaakt', details: molliePayment }) };
    }

    await fetch(`${SUPABASE_URL}/rest/v1/orders?id=in.(${orderIds})`, {
      method: 'PATCH',
      headers: {
        apikey: SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ mollie_payment_id: molliePayment.id })
    });

    return {
      statusCode: 200,
      body: JSON.stringify({ checkoutUrl: molliePayment._links.checkout.href })
    };
  } catch (err) {
    console.error(err);
    return { statusCode: 500, body: JSON.stringify({ error: 'Serverfout', details: String(err) }) };
  }
};
