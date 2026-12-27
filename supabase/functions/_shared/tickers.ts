// Finnhub's US symbol list is 8.7MB of names, FIGIs and MICs; the journal reads only
// the ticker. Anything but a list is an upstream error and passes through unchanged.
export function tickersOnly(text: string): string {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) return text;
  return JSON.stringify(list.map((x) => ({ symbol: x.symbol })));
}
