// Returns the Mollie payment status for an order, server-side only.
// The browser passes the order id from the redirect URL; the Mollie API key
// never leaves the server. Response contains only a status string.
exports.handler = async function (event) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  const SUPABASE_URL = process.env.SUPABASE_URL;
  const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const MOLLIE_API_KEY = process.env.MOLLIE_API_KEY;
  const orderId = String((event.queryStringParameters || {}).order || '').trim();

  if (!/^[A-Za-z0-9_-]{8,64}$/.test(orderId)) {
    return { statusCode: 400, headers, body: JSON.stringify({ status: 'unknown', error: 'Missing order' }) };
  }

  try {
    let orderStatus = null;
    let paymentId = null;

    if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) {
      const orderRes = await fetch(
        `${SUPABASE_URL}/rest/v1/orders?id=eq.${encodeURIComponent(orderId)}&select=id,status,mollie_payment_id`,
        { headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` } }
      );
      if (orderRes.ok) {
        const orders = await orderRes.json();
        const order = orders && orders[0];
        if (order) {
          orderStatus = order.status || null;
          paymentId = order.mollie_payment_id || null;
        }
      }
    }

    // Ask Mollie directly when we know the payment id: this is authoritative
    // even before the webhook has updated the order row.
    if (paymentId && MOLLIE_API_KEY) {
      const res = await fetch(`https://api.mollie.com/v2/payments/${encodeURIComponent(paymentId)}`, {
        headers: { Authorization: `Bearer ${MOLLIE_API_KEY}` }
      });
      if (res.ok) {
        const payment = await res.json();
        if (payment && payment.status) {
          return { statusCode: 200, headers, body: JSON.stringify({ status: payment.status, order: orderId }) };
        }
      }
    }

    // Fallback: status recorded by the webhook (paid/canceled/failed/expired/open).
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ status: orderStatus || 'unknown', order: orderId })
    };
  } catch (err) {
    console.error('check-payment failed', err);
    return { statusCode: 200, headers, body: JSON.stringify({ status: 'unknown', order: orderId }) };
  }
};
