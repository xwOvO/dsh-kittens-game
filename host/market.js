// Only the quote crosses the Worker/engine boundary. Never forward a URL,
// headers or game data from the runtime to a price provider.
export async function readGoldPrice(signal, request = fetch) {
  if (signal.aborted) return null
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  try {
    const response = await request('https://api.gold-api.com/price/XAU', {
      method:'GET', redirect:'error', credentials:'omit', referrerPolicy:'no-referrer',
      cache:'no-store', signal:timeout
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return null
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > 4096) return null
      chunks.push(chunk)
    }
    const { symbol, currency, price } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!timeout.aborted && symbol === 'XAU' && currency === 'USD' && Number.isFinite(price) && price > 0) {
      return price
    }
  } catch { /* Keep the last HODL quote on transport or decoding errors. */ }
  return null
}
