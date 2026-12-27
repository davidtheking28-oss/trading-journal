import { assertEquals } from 'https://deno.land/std@0.208.0/assert/mod.ts';
import { tickersOnly } from './tickers.ts';

Deno.test('the symbol list keeps only the tickers, in the shape the page reads', () => {
  const list = [{ symbol: 'AAPL', description: 'APPLE INC', figi: 'BBG000B9XRY4', mic: 'XNAS' }, { symbol: 'BRK.B', description: 'BERKSHIRE' }];
  assertEquals(JSON.parse(tickersOnly(JSON.stringify(list))), [{ symbol: 'AAPL' }, { symbol: 'BRK.B' }]);
});

Deno.test('an upstream error is passed on as it came', () => {
  assertEquals(tickersOnly('{"error":"limit"}'), '{"error":"limit"}');
});
