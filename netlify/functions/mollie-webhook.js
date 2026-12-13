// Mollie calls this URL (form-encoded) whenever a payment's status changes.
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const MOLLIE_API_KEY = process.env.MOLLIE_API_KEY;

  try {
    const params = new URLSearchParams(event.body);
    const paymentId = params.get('id');
    if (!paymentId) return { statusCode: 400, body: 'Missing id' };

    const res = await fetch(`https://api.mollie.com/v2/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${MOLLIE_API_KEY}` }
    });
    const payment = await res.json();
    const status = payment.status || 'unknown';
    const orderIds = payment.metadata && (payment.metadata.orderIds || payment.metadata.orderId);
    const orderIdList = orderIds ? String(orderIds).split(',') : [];

    const newlyPaidOrders = [];
    for (const orderId of orderIdList) {
      const orderRes = await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${orderId}&select=*`, {
        headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` }
      });
      const orders = await orderRes.json();
      const order = orders && orders[0];
      await fetch(`${SUPABASE_URL}/rest/v1/orders?id=eq.${orderId}`, {
        method: 'PATCH',
        headers: {
          apikey: SUPABASE_SERVICE_ROLE_KEY,
          Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ status: status })
      });
      if (status === 'paid' && order && order.status !== 'paid') newlyPaidOrders.push(order);
      if (status === 'paid' && order && order.status !== 'paid' && order.product_id) {
        const prodRes = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(order.product_id)}&select=stock`, {
          headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` }
        });
        const prods = await prodRes.json();
        const prod = prods && prods[0];
        if (prod && prod.stock != null) {
          await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(order.product_id)}`, {
            method: 'PATCH',
            headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ stock: Math.max(0, Number(prod.stock) - Number(order.qty || 1)) })
          });
        }
      }
    }


    if (status === 'paid' && newlyPaidOrders.length) {
      try {
        await sendOrderEmail(newlyPaidOrders, payment, paymentId, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
      } catch (mailErr) {
        console.error('Order email failed', mailErr);
      }
    }

    return { statusCode: 200, body: 'ok' };
  } catch (err) {
    console.error(err);
    return { statusCode: 500, body: 'error' };
  }
};

async function sendOrderEmail(orders, payment, paymentId, supabaseUrl, supabaseKey) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.log('BREVO_API_KEY not set; skipping order email');
    return;
  }
  const to = process.env.ORDER_NOTIFY_EMAIL || 'derijnvlier@outlook.com';
  const from = process.env.ORDER_FROM_EMAIL || 'derijnvlier@outlook.com';
  const first = orders[0] || {};
  const totalPaid = payment && payment.amount && payment.amount.value
    ? payment.amount.value
    : first.total;

  // Fetch a small product image per order line (orders don't store image_url).
  const imageByProduct = {};
  if (supabaseUrl && supabaseKey) {
    const ids = [...new Set(orders.map(function (o) { return o.product_id; }).filter(Boolean))];
    for (const pid of ids) {
      try {
        const r = await fetch(supabaseUrl + '/rest/v1/products?id=eq.' + encodeURIComponent(pid) + '&select=image_url', {
          headers: { apikey: supabaseKey, Authorization: 'Bearer ' + supabaseKey }
        });
        const rows = await r.json();
        if (rows && rows[0] && rows[0].image_url) imageByProduct[pid] = rows[0].image_url;
      } catch (e) { /* image is optional */ }
    }
  }

  var giftImages = {
    'cadeauset-bloemen':'https://lnzckfohmfifcjecmnvy.supabase.co/storage/v1/object/public/product-images/products/peony-red-3d-v2.jpg',
    'cadeauset-feest':'https://lnzckfohmfifcjecmnvy.supabase.co/storage/v1/object/public/product-images/products/party-hat-3d-v2.jpg',
    'cadeauset-astronaut':'https://lnzckfohmfifcjecmnvy.supabase.co/storage/v1/object/public/product-images/products/astronaut-cream-3d-v2.jpg'
  };
  Object.keys(giftImages).forEach(function(pid){ if(!imageByProduct[pid]) imageByProduct[pid]=giftImages[pid]; });
  const esc = function (v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };
  const money = function (v) { return v != null ? 'EUR ' + Number(v).toFixed(2) : '-'; };

  const lines = orders.map(function (o) {
    return '- ' + (o.product_name || o.product_id || 'Product') + ' x' + (o.qty || 1) +
      (o.price != null ? ' (EUR ' + Number(o.price).toFixed(2) + ' per stuk)' : '');
  }).join('\n');
  const text = [
    'Er is een nieuwe bestelling betaald op mousahalzaheri.com.',
    '',
    'Producten:',
    lines,
    '',
    'Klant: ' + (first.customer_name || '-'),
    'Adres: ' + (first.address || '-'),
    'Telefoon: ' + (first.phone || '-'),
    first.notes ? 'Opmerkingen: ' + first.notes : null,
    '',
    'Totaal betaald: ' + money(totalPaid),
    'Mollie betaling: ' + paymentId,
    'Bestelnummer(s): ' + orders.map(function (o) { return o.id; }).join(', ')
  ].filter(function (l) { return l !== null; }).join('\n');

  const productRows = orders.map(function (o) {
    const img = o.image_url || imageByProduct[o.product_id];
    const imgCell = img
      ? '<td style="padding:8px 12px 8px 0;vertical-align:top;"><img src="' + esc(img) + '" alt="" width="80" height="80" style="width:80px;height:80px;object-fit:cover;border-radius:10px;display:block;"></td>'
      : '';
    return '<tr>' + imgCell +
      '<td style="padding:8px 0;vertical-align:top;font-family:Arial,sans-serif;font-size:15px;color:#222;">' +
      '<strong>' + esc(o.product_name || o.product_id || 'Product') + '</strong><br>' +
      'Aantal: ' + esc(o.qty || 1) +
      (o.price != null ? '<br>Prijs per stuk: ' + esc(money(o.price)) : '') +
      '</td></tr>';
  }).join('');

  const htmlContent =
    '<div style="font-family:Arial,sans-serif;color:#222;max-width:560px;">' +
    '<h2 style="margin:0 0 8px;">Nieuwe bestelling - Mousah Al Zaheri</h2>' +
    '<p style="margin:0 0 16px;">Er is een nieuwe bestelling betaald op mousahalzaheri.com.</p>' +
    '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:16px;">' + productRows + '</table>' +
    '<p style="margin:0 0 4px;"><strong>Klant:</strong> ' + esc(first.customer_name || '-') + '</p>' +
    '<p style="margin:0 0 4px;"><strong>Adres:</strong> ' + esc(first.address || '-') + '</p>' +
    '<p style="margin:0 0 4px;"><strong>Telefoon:</strong> ' + esc(first.phone || '-') + '</p>' +
    (first.notes ? '<p style="margin:0 0 4px;"><strong>Opmerkingen:</strong> ' + esc(first.notes) + '</p>' : '') +
    '<p style="margin:12px 0 4px;"><strong>Totaal betaald:</strong> ' + esc(money(totalPaid)) + '</p>' +
    '<p style="margin:0 0 4px;color:#666;font-size:13px;">Mollie betaling: ' + esc(paymentId) + '</p>' +
    '<p style="margin:0;color:#666;font-size:13px;">Bestelnummer(s): ' + esc(orders.map(function (o) { return o.id; }).join(', ')) + '</p>' +
    '</div>';

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: from, name: 'Mousah Al Zaheri' },
      to: [{ email: to }],
      subject: 'Nieuwe bestelling - Mousah Al Zaheri',
      htmlContent: htmlContent,
      textContent: text
    })
  });
  if (!res.ok) {
    console.error('Brevo error', res.status, await res.text());
  }

  // Customer confirmation (separate try/catch: never break owner email/webhook).
  try {
    let customerEmail = first.customer_email || first.email || '';
    if (!customerEmail && first.notes) {
      const m = String(first.notes).match(/E-mail:\s*([^\s|]+@[^\s|]+)/i);
      if (m) customerEmail = m[1];
    }
    customerEmail = String(customerEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) return;
    const orderNo = orders.map(function (o) { return String(o.id || '').slice(0, 8).toUpperCase(); }).filter(Boolean).join(', ');
    const custText = [
      'Mousah Al Zaheri',
      'Bedankt voor uw bestelling!',
      orderNo ? ('Bestelnummer: ' + orderNo) : null,
      '',
      'Uw bestelling:',
      lines,
      '',
      'Totaal betaald (inclusief verzending): ' + money(totalPaid),
      '',
      'Bezorgadres:',
      (first.customer_name || ''),
      (first.address || '-'),
      first.phone ? ('Telefoon: ' + first.phone) : null,
      'Verzending: EUR 4.95, gratis vanaf EUR 35.',
      'Wij verzenden binnen 1-2 werkdagen.',
      '',
      'Vragen? Neem contact met ons op via derijnvlier@outlook.com.',
      'Retourneren kan binnen 14 dagen na ontvangst; kaarsen moeten ongebruikt en onbeschadigd zijn. Retourkosten zijn voor de klant.',
      '',
      'Met vriendelijke groet,',
      'Mousah Al Zaheri'
    ].filter(function (l) { return l !== null; }).join('\n');
    const custHtml =
      '<div style="font-family:Arial,sans-serif;color:#222;max-width:560px;">' +
      '<div style="background:#0b0906;color:#e9cd94;text-align:center;padding:22px 16px;border-bottom:2px solid #c9974a;">' +
      '<div style="font-family:Georgia,serif;font-size:24px;letter-spacing:.04em;">Mousah Al Zaheri</div>' +
      '<div style="color:#b3a68c;font-size:12px;margin-top:4px;">Because you deserve to feel special</div></div>' +
      '<div style="padding:20px 4px 0;">' +
      '<h2 style="margin:0 0 8px;">Bedankt voor uw bestelling!</h2>' +
      '<p style="margin:0 0 8px;">Bedankt voor uw bestelling bij Mousah Al Zaheri. Wij hebben uw betaling ontvangen.</p>' +
      (orderNo ? '<p style="margin:0 0 16px;color:#555;">Bestelnummer: <strong>' + esc(orderNo) + '</strong></p>' : '') +
      '<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:16px;">' + productRows + '</table>' +
      '<p style="margin:0 0 4px;"><strong>Totaal betaald (inclusief verzending):</strong> ' + esc(money(totalPaid)) + '</p>' +
      '<p style="margin:0 0 4px;">Verzending: &euro; 4,95, gratis vanaf &euro; 35. Wij verzenden binnen 1-2 werkdagen.</p>' +
      '<p style="margin:12px 0 4px;">Vragen? Neem contact met ons op via <a href="mailto:derijnvlier@outlook.com">derijnvlier@outlook.com</a>.</p>' +
      '<p style="margin:0 0 4px;color:#555;font-size:14px;">Retourneren kan binnen 14 dagen na ontvangst; kaarsen moeten ongebruikt en onbeschadigd zijn. Retourkosten zijn voor de klant.</p>' +
      '<div style="background:#f7f2e7;border:1px solid #e3d5b8;padding:12px 14px;margin:16px 0;">' +
      '<strong>Bezorgadres</strong><br>' + esc(first.customer_name || '') + '<br>' + esc(first.address || '-') +
      (first.phone ? '<br>' + esc(first.phone) : '') + '</div>' +
      '<p style="margin:16px 0 0;">Met vriendelijke groet,<br>Mousah Al Zaheri</p>' +
      '</div></div>';
    const custRes = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: from, name: 'Mousah Al Zaheri' },
        to: [{ email: customerEmail, name: first.customer_name || undefined }],
        replyTo: { email: 'derijnvlier@outlook.com', name: 'Mousah Al Zaheri' },
        subject: 'Bedankt voor uw bestelling - Mousah Al Zaheri',
        htmlContent: custHtml,
        textContent: custText
      })
    });
    if (!custRes.ok) console.error('Brevo customer email error', custRes.status, await custRes.text());
  } catch (custErr) {
    console.error('Customer confirmation email failed', custErr);
  }
}
