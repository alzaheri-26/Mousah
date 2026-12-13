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
        await sendOrderEmail(newlyPaidOrders, payment, paymentId);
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

async function sendOrderEmail(orders, payment, paymentId) {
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
    'Totaal betaald: EUR ' + (totalPaid != null ? Number(totalPaid).toFixed(2) : '-'),
    'Mollie betaling: ' + paymentId,
    'Bestelnummer(s): ' + orders.map(function (o) { return o.id; }).join(', ')
  ].filter(function (l) { return l !== null; }).join('\n');
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: from, name: 'Mousah Al Zaheri' },
      to: [{ email: to }],
      subject: 'Nieuwe bestelling - Mousah Al Zaheri',
      textContent: text
    })
  });
  if (!res.ok) {
    console.error('Brevo error', res.status, await res.text());
  }
}
