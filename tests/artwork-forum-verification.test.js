import { expect, it, vi } from 'vitest'
const { withWindowFallback } = require('../electron/downloads/forumWindowFetch')

// No Electron window or real provider request is made in these fixtures.
const response = (status, body, verification = false) => ({
  status, ok: status === 200,
  headers: { get: name => verification && name === 'cf-mitigated' ? 'challenge' : null },
  text: vi.fn(async () => body),
})
const tryRead = (request, onSteer = vi.fn()) => withWindowFallback(101, '', {
  siteLabel: 'F95Zone', response: request, stages: {}, challengeOnly: true, allowVerificationWindow: false, onSteer,
})

it('preserves a normal thread response without opening a verification window', async () => {
  const onSteer = vi.fn()
  await expect(tryRead(response(200, '<html>fixture thread</html>'), onSteer))
    .resolves.toMatchObject({ html: '<html>fixture thread</html>' })
  expect(onSteer).not.toHaveBeenCalled()
})

it('does not reopen verification when the run already used its single window', async () => {
  const onSteer = vi.fn()
  await expect(tryRead(response(403, '', true), onSteer))
    .rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED', status: 403 })
  await expect(tryRead(response(403, '<html>Private thread</html>'), onSteer))
    .rejects.toMatchObject({ code: '', status: 403 })
  await expect(tryRead(response(429, 'try again later'), onSteer))
    .rejects.toMatchObject({ status: 429 })
  await expect(tryRead(response(503, 'try again later', true), onSteer))
    .rejects.toMatchObject({ status: 503 })
  expect(onSteer).not.toHaveBeenCalled()
})
