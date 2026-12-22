import { afterEach, expect, it, vi } from 'vitest'
import Module from 'node:module'

const axios = require('axios')
const { login } = require('../electron/accounts/xenforoAuth')
const form = (provider = 'totp', action = 'login/two-step') =>
  `<html data-logged-in="false"><form method="post" action="${action}">
  <input type="hidden" name="provider" value="${provider}">
  <input type="hidden" name="_xfToken" value="step-csrf">
  <input type="text" name="code" autocomplete="one-time-code">
  </form></html>`

afterEach(() => vi.restoreAllMocks())

it('submits a user-entered code only to the verified forum route, continuing the original cookie session', async () => {
  const get = vi.spyOn(axios, 'get')
    .mockResolvedValueOnce({ status: 200, headers: { 'set-cookie': ['xf_session=first'] }, data: '<input name="_xfToken" value="login-csrf">' })
    .mockResolvedValueOnce({ status: 200, headers: { 'set-cookie': ['xf_session=step'] }, data: form() })
  const post = vi.spyOn(axios, 'post')
    .mockResolvedValueOnce({ status: 303, headers: { location: '/login/two-step' }, data: '' })
    .mockResolvedValueOnce({ status: 200, headers: {}, data: form() })
    .mockResolvedValueOnce({ status: 200, headers: { 'set-cookie': ['xf_user=authenticated'] }, data: '<html data-logged-in="true"></html>' })
  const challenge = await login('f95', 'disposable-fixture', 'fixture-password', { allowInlineTwoStep: true }).catch(err => err)
  expect(challenge.code).toBe('TWO_FACTOR_REQUIRED')
  expect(get.mock.calls.map(args => args[0])).toEqual([
    'https://f95zone.to/login/login', 'https://f95zone.to/login/two-step',
  ])
  await expect(challenge.completeTwoStep('000000')).rejects.toThrow('not accepted')
  expect(await challenge.completeTwoStep('123456')).toContainEqual({
    name: 'xf_user', value: 'authenticated', domain: 'f95zone.to', path: '/',
  })
  const [url, body, headers] = post.mock.calls[2]
  expect(url).toBe('https://f95zone.to/login/two-step')
  expect(Object.fromEntries(new URLSearchParams(body))).toMatchObject({ code: '123456', _xfToken: 'step-csrf', provider: 'totp' })
  expect(body).not.toContain('fixture-password')
  expect(body).not.toContain('trust=')
  expect(headers.maxRedirects).toBe(0)
  expect(headers.headers.Cookie).toBe('xf_session=step')
})

it.each([
  ['https://other.invalid/login/two-step', form()],
  ['/login/two-step', form('passkey')],
  ['/login/two-step', form('totp', 'https://other.invalid/collect')],
])('does not submit codes for unsupported prompts or redirect to %s', async (location, body) => {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, headers: {}, data: body })
  const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 303, headers: { location }, data: '' })
  await expect(login('f95', 'fixture', 'password', { allowInlineTwoStep: true })).rejects.not.toHaveProperty('completeTwoStep')
  expect(post).toHaveBeenCalledTimes(1)
  expect(get.mock.calls.every(([url]) => url.startsWith('https://f95zone.to/'))).toBe(true)
})

it('scopes a pending code to the window that verified the password and invalidates it on cancel', async () => {
  const completeTwoStep = vi.fn(async () => [])
  const load = Module._load
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { safeStorage: { isEncryptionAvailable: () => true } }
    if (request === './xenforoAuth') return {
      SITES: { f95: {} },
      login: async () => { throw Object.assign(new Error('Code required'), { code: 'TWO_FACTOR_REQUIRED', completeTwoStep }) },
    }
    return load.call(this, request, ...rest)
  }
  let accountStore
  try {
    delete require.cache[require.resolve('../electron/accounts/accountStore')]
    accountStore = require('../electron/accounts/accountStore')
  } finally { Module._load = load }
  const { challengeId } = await accountStore.verifyAccount('f95', 'fixture', 'password', 11)
  expect(challengeId).toBeTruthy()
  expect(await accountStore.verifyAccountTwoStep('f95', challengeId, '111111', 22)).toMatchObject({ code: 'RESTART_LOGIN' })
  expect(await accountStore.verifyAccountTwoStep('f95', challengeId, 'invalid', 11)).toMatchObject({ ok: false })
  expect(completeTwoStep).not.toHaveBeenCalled()
  await accountStore.cancelAccountTwoStep('f95', challengeId, 11)
  expect(await accountStore.verifyAccountTwoStep('f95', challengeId, '111111', 11)).toMatchObject({ code: 'RESTART_LOGIN' })
  expect(completeTwoStep).not.toHaveBeenCalled()
})
