// One-time stock correction (2026-12-13): set confirmed stock to 10. Removed after use.
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method not allowed' };
  if ((event.headers['x-stock-token'] || '') !== '543b508120a1eeab4683d4ccc744ad90f49155621d8e3bb8') return { statusCode: 403, body: 'Forbidden' };
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const ids = ['peony-red','peony-turquoise','pumpkin-set','chrysanthemum','party-hat'];
  const results = {};
  for (const id of ids) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/products?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify({ stock: 10 })
    });
    const data = await res.json().catch(() => null);
    results[id] = { status: res.status, stock: data && data[0] ? data[0].stock : null };
  }
  return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(results) };
};
