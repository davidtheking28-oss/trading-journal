import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2.39.3';
import { resolveQuote, yahooHistoricalClose } from '../_shared/quote.ts';
import { serveCached } from '../_shared/swr.ts';
import { tickersOnly } from '../_shared/tickers.ts';

const CORS = {
  'Access-Control-Allow-Origin': 'https://davidtheking28-oss.github.io',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

  const authHeader = req.headers.get('Authorization') ?? '';
  const token = authHeader.replace('Bearer ', '').trim();
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } }
  );

  const { data: { user }, error } = await supabase.auth.getUser(token);
  if (error || !user) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  // The project's Auth is shared with other apps; only journal members may spend the shared
  // data-source quota (the database already enforces the same list).
  const [{ data: isMember }, { data: settings }] = await Promise.all([
    supabase.rpc('journal_access_allowed'),
    supabase.from('user_settings').select('finnhub_key').eq('user_id', user.id).single(),
  ]);
  if (isMember !== true) {
    return new Response(JSON.stringify({ error: 'Journal access is limited to existing members' }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }

  const userKey = (settings?.finnhub_key && /^[A-Za-z0-9_]{10,40}$/.test(settings.finnhub_key))
    ? settings.finnhub_key
    : null;
  const apiKey = userKey ?? (Deno.env.get('FINNHUB_API_KEY') ?? '');
  const usingSharedKey = !userKey;

  if (!apiKey || !/^[A-Za-z0-9_]{10,40}$/.test(apiKey)) {
    return new Response(
      JSON.stringify({ error: 'No Finnhub API key configured.' }),
      { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
    );
  }

  if (usingSharedKey) {
    const windowStart = new Date(Date.now() - 60_000).toISOString();
    const { count: recentCount } = await supabase
      .from('ai_requests')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .gte('created_at', windowStart);

    if ((recentCount ?? 0) >= 30) {
      return new Response(
        JSON.stringify({ error: 'Rate limit exceeded. Try again in a minute.' }),
        { status: 429, headers: { ...CORS, 'Content-Type': 'application/json' } }
      );
    }
    await supabase.from('ai_requests').insert({ user_id: user.id });
  }

  const url = new URL(req.url);
  const path = url.searchParams.get('path') ?? 'stock/symbol';

  const ALLOWED_PATHS = ['stock/symbol', 'stock/profile2', 'stock/metric', 'quote', 'stock/earnings', 'stock/financials-reported', 'history'];
  if (!ALLOWED_PATHS.includes(path)) {
    return new Response(JSON.stringify({ error: 'Path not allowed' }), { status: 403, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }

  const symbol    = (url.searchParams.get('symbol') ?? '').toUpperCase().replace(/[^A-Z0-9._:^\-]/g, '').slice(0, 24);
  const symbols   = url.searchParams.get('symbols') ?? '';
  const dateParam = url.searchParams.get('date') ?? '';
  const metric    = url.searchParams.get('metric') ?? '';
  const freq      = url.searchParams.get('freq') ?? '';
  const exchange  = /^[A-Z]{1,4}$/.test(url.searchParams.get('exchange') ?? '') ? (url.searchParams.get('exchange') ?? 'US') : 'US';

  // Batch quotes: the live P&L card was opening one edge-function call per
  // symbol, each paying the full auth+settings+rate-limit round trip before
  // ever reaching Finnhub. One call here does that overhead once and fans the
  // Finnhub requests out server-side instead.
  if (path === 'quote' && symbols) {
    const list = [...new Set(symbols.split(',').map(s => s.trim().toUpperCase()).filter(Boolean))].slice(0, 50);
    const results: Record<string, unknown> = {};
    // Each symbol is resolved independently and with its own timeout, so one
    // slow or failing symbol can no longer hold up (or sink) the whole batch.
    // resolveQuote retries Finnhub once and then falls back to Yahoo — see the
    // measurements in _shared/quote.ts for why a single attempt is not enough.
    await Promise.all(list.map(async sym => {
      results[sym] = await resolveQuote(sym, apiKey);
    }));
    return new Response(JSON.stringify(results), {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  // Single-symbol quotes go through the same resolver as the batch above. The
  // investments table, the position calculator and the missed-trades card all
  // call this shape, and Finnhub's transient 503s are not specific to the batch
  // path — leaving this as a raw passthrough left three surfaces exposed to the
  // exact failure the batch was fixed for.
  if (path === 'quote' && symbol) {
    const q = await resolveQuote(symbol.trim().toUpperCase(), apiKey);
    // `c: 0` is the shape every caller here already reads as "no price", so an
    // unresolved symbol keeps answering 200 rather than becoming a new error
    // case for four call sites to learn.
    return new Response(JSON.stringify(q ?? { c: 0 }), {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  // Missed Opportunities' "was this month actually good" summary — the close
  // on or before a specific past date, not a live price. An immutable
  // historical value, so this is safe to cache hard at the edge/browser
  // level unlike every other path here.
  if (path === 'history' && symbol && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    const c = await yahooHistoricalClose(symbol.trim().toUpperCase(), dateParam);
    return new Response(JSON.stringify(c !== null ? { c } : { c: null }), {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=86400' },
    });
  }

  let finnhubUrl  = `https://finnhub.io/api/v1/${path}?token=${encodeURIComponent(apiKey)}`;
  if (path === 'stock/symbol') finnhubUrl += `&exchange=${exchange}`;
  if (symbol) finnhubUrl += `&symbol=${encodeURIComponent(symbol)}`;
  if (path === 'stock/metric' && metric) finnhubUrl += `&metric=${encodeURIComponent(metric)}`;
  if (path === 'stock/financials-reported' && freq) finnhubUrl += `&freq=${encodeURIComponent(freq)}`;

  // Same fix as alphavantage: a Cache-Control response header on an
  // authenticated fetch() reply caches nothing — every user's lookup of the
  // same symbol's profile/metrics/earnings hit Finnhub live. `quote` above
  // already goes through resolveQuote (its own retry+Yahoo fallback, no
  // caching — it's meant to be live).
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const cacheKey = `fh:${path === 'stock/symbol' ? 'tickers' : path}:${symbol}:${exchange}:${metric}:${freq}`;
  const fetchFresh = async () => {
    const upstream = await fetch(finnhubUrl, { headers: { 'User-Agent': 'trading-journal/2.0' } });
    if (!upstream.ok) return null;
    const text = await upstream.text();
    const data = path === 'stock/symbol' ? tickersOnly(text) : text;
    await admin.from('market_cache').upsert({ cache_key: cacheKey, payload: data, refreshed_at: new Date().toISOString() });
    return data;
  };

  try {
    const ttl = path === 'stock/financials-reported' ? 60 * 60_000 : 4 * 60 * 60_000;
    const { payload } = await serveCached(admin, cacheKey, ttl, 48 * 60 * 60_000, fetchFresh);
    if (payload === null) {
      return new Response(JSON.stringify({ error: 'Failed to fetch data' }), { status: 502, headers: { ...CORS, 'Content-Type': 'application/json' } });
    }
    return new Response(payload, { headers: { ...CORS, 'Content-Type': 'application/json' } });
  } catch (e) {
    console.error('[finnhub] upstream error:', e);
    return new Response(JSON.stringify({ error: 'Failed to fetch data' }), {
      status: 502, headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  }
});
