import test from 'node:test'
import assert from 'node:assert/strict'
import { readGoldPrice } from '../host/market.js'

const quote = { symbol:'XAU', currency:'USD', price:3210.12345 }

test('the gold feed uses only a fixed anonymous GET and preserves the full USD price', async () => {
  let sent
  const value = await readGoldPrice(new AbortController().signal, async (url, options) => {
    sent = { url, ...options }
    return Response.json(quote)
  })
  const {signal, ...request} = sent
  assert.ok(signal instanceof AbortSignal)
  assert.deepEqual(request, {
    url:'https://api.gold-api.com/price/XAU', method:'GET', redirect:'error',
    credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store'
  })
  assert.equal(value,quote.price)
})

test('unavailable, malformed, oversized and non-XAU/USD responses produce no quote', async () => {
  const signal = new AbortController().signal
  for (const response of [
    new Response(null), new Response('{'), Response.json(null),
    Response.json(quote,{status:429}), Response.json({...quote, padding:' '.repeat(4096)}),
    Response.json({...quote,symbol:'BTC'}), Response.json({...quote,currency:'EUR'}),
    ...[undefined,null,'3210',0,-1].map(price => Response.json({...quote,price})),
    new Response('{"symbol":"XAU","currency":"USD","price":1e400}')
  ]) assert.equal(await readGoldPrice(signal,async () => response),null)
  assert.equal(await readGoldPrice(signal,async () => { throw new Error('offline') }),null)
})

test('cancellation aborts the request and discards even a late successful response', async () => {
  const cancel = new AbortController()
  let sent, count = 0
  const request = async (_, {signal}) => {
    count++
    sent = signal
    cancel.abort()
    return Response.json(quote)
  }
  assert.equal(await readGoldPrice(cancel.signal,request),null)
  assert.equal(sent.aborted,true)
  assert.equal(await readGoldPrice(cancel.signal,request),null)
  assert.equal(count,1)
})
