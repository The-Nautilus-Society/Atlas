import { describe, it, expect, afterEach } from 'vitest'
import Module from 'module'

// #496: the rank-card scrape used to answer 'Free' whenever no owned card was
// found -- including when the page held no rank cards at all (markup change, or
// an expired session served the login page with a 200). 'Free' is cached for
// lcTierRecheckDays, so a Plus user lost Games+ for a month with no error.
// A page without a single rank card is inconclusive and must return null.

const COOKIES = [{ name: 'xf_user', value: '1' }, { name: 'xf_session', value: '2' }]

const card = (itemId, buttonText) =>
  `<article class="ecCard"><input type="hidden" name="item_id" value="${itemId}">` +
  `<button class="ecBuy-button">${buttonText}</button></article>`

let restoreLoad = null

const loadWithPage = (html) => {
  const axiosStub = { get: async () => ({ status: 200, data: html }) }
  const windowStub = { fetchUrlViaWindow: async () => null, isAvailable: () => false }
  const originalLoad = Module._load
  Module._load = function patched(request, parent, isMain) {
    if (request === 'axios') return axiosStub
    if (String(request).endsWith('downloads/forumWindowFetch')) return windowStub
    return originalLoad.call(this, request, parent, isMain)
  }
  restoreLoad = () => { Module._load = originalLoad }
  const resolved = require.resolve('../electron/accounts/xenforoAuth.js')
  delete require.cache[resolved]
  return require('../electron/accounts/xenforoAuth.js')
}

afterEach(() => {
  if (restoreLoad) restoreLoad()
  restoreLoad = null
})

describe('scrapeLcTierFromProfile rank cards (#496)', () => {
  it('returns null, not Free, when the page has no rank cards (login page or changed markup)', async () => {
    const auth = loadWithPage('<html data-logged-in="false"><body><form action="/login/login"></form></body></html>')
    expect(await auth.scrapeLcTierFromProfile(COOKIES)).toBeNull()
  })

  it('returns null when the only cards on the page are not rank items', async () => {
    const auth = loadWithPage(`<html><body>${card(999, 'Not enough funds')}</body></html>`)
    expect(await auth.scrapeLcTierFromProfile(COOKIES)).toBeNull()
  })

  it('returns Free when rank cards were parsed and none is owned', async () => {
    const auth = loadWithPage(`<html><body>${card(2, 'Not enough funds')}${card(6, 'Out of stock')}</body></html>`)
    expect(await auth.scrapeLcTierFromProfile(COOKIES)).toBe('Free')
  })

  it('returns VIP when a rank card is owned', async () => {
    const auth = loadWithPage(`<html><body>${card(2, 'Not enough funds')}${card(7, '<span>Owned</span>')}</body></html>`)
    expect(await auth.scrapeLcTierFromProfile(COOKIES)).toBe('VIP')
  })
})
