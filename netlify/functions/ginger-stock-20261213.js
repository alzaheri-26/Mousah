// One-time: upsert gingerbread candle rows into Supabase products. Removed after use.
exports.handler = async function (event) {
  if (!event.queryStringParameters || event.queryStringParameters.t !== '83191fe2a97f268e95ead00f6e26b147') {
    return { statusCode: 404, body: 'not found' };
  }
  const SUPABASE_URL = process.env.SUPABASE_URL;
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const rows = [
    { id:'gingerbread-cream', name:'Peperkoekmannetje Kaars – Crème', category:'candle', price:7.99,
      description:'Vrolijk handgemaakt peperkoekmannetje met muts en strikje in crème, op een rond voetje. Leuk voor de winter en feestdagen.',
      image_url:'https://mousahalzaheri.com/images/gingerbread-cream.svg?v=1', stock:10 },
    { id:'gingerbread-red', name:'Peperkoekmannetje Kaars – Rood', category:'candle', price:7.99,
      description:'Vrolijk handgemaakt peperkoekmannetje met muts en strikje in rood, op een rond voetje. Leuk voor de winter en feestdagen.',
      image_url:'https://mousahalzaheri.com/images/gingerbread-red.svg?v=1', stock:10 }
  ];
  const res = await fetch(SUPABASE_URL + '/rest/v1/products', {
    method: 'POST',
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json',
               Prefer: 'resolution=merge-duplicates,return=representation' },
    body: JSON.stringify(rows)
  });
  const data = await res.json().catch(() => null);
  return { statusCode: res.ok ? 200 : 500,
           body: JSON.stringify({ ok: res.ok, rows: Array.isArray(data) ? data.map(r => ({id:r.id,price:r.price,stock:r.stock})) : data }) };
};
