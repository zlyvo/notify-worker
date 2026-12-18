import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { generateKeyPairSync, verify } from 'node:crypto'
import worker from './index.mjs'

function fixture() {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))
  const env = {
    REGISTER_TOKEN: 'registration-test',
    WEBHOOK_TOKEN: 'sender-test',
    DB: { prepare(sql) {
      const stmt = db.prepare(sql)
      return { bind: (...args) => ({
        first: () => stmt.get(...args),
        run: () => ({ success: true, changes: stmt.run(...args).changes })
      }) }
    } }
  }
  const call = (path, auth, payload, method = 'POST') => worker.fetch(new Request('https://test.example/api/' + path, {
    method, headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }), env)
  const device = { id: crypto.randomUUID(), key: crypto.randomUUID(), token: 'token1' }
  return { call, env, device }
}

test('registration and device management require their own credentials', async () => {
  const { call, env, device } = fixture()
  const route = 'device/' + device.id
  assert.equal((await call('register', env.WEBHOOK_TOKEN, device)).status, 401)
  assert.equal((await call('register', env.REGISTER_TOKEN, device)).status, 204)
  assert.equal((await call(route, env.REGISTER_TOKEN, undefined, 'DELETE')).status, 401)
  assert.equal((await call('webhook/' + device.id, device.key, {})).status, 401)
  assert.equal((await call('webhook/' + device.id, env.WEBHOOK_TOKEN, { message: 'é'.repeat(2100) })).status, 413)
  assert.equal((await call(route, device.key, undefined, 'DELETE')).status, 204)
  assert.equal((await call('webhook/' + device.id, env.WEBHOOK_TOKEN, {})).status, 404)
})

test('OAuth signature, refreshed token, nested payload, caching and FCM failures', async t => {
  const { call, env, device } = fixture()
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    private_key_id: crypto.randomUUID(), client_email: 'test@example.org', project_id: 'notify-82a89'
  })
  const payload = { title: 'Test', message: 'Order', order: { id: 42 } }
  let grants = 0, sent = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      grants++
      const [header, data, signature] = options.body.get('assertion').split('.')
      assert.ok(verify('RSA-SHA256', Buffer.from(header + '.' + data), publicKey, Buffer.from(signature, 'base64url')))
      return Response.json({ access_token: 'access', expires_in: 3600 })
    }
    assert.equal(url, 'https://fcm.googleapis.com/v1/projects/notify-82a89/messages:send')
    assert.equal(options.headers.Authorization, 'Bearer access')
    const { message } = JSON.parse(options.body)
    assert.equal(message.token, 'updated-token')
    assert.equal(message.data.device, device.id)
    assert.deepEqual(JSON.parse(message.data.payload), payload)
    if (++sent === 1) return Response.json({ name: 'test-id' })
    return Response.json({ error: { details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 })
  })
  await call('register', env.REGISTER_TOKEN, device)
  assert.equal((await call('device/' + device.id, device.key, { token: 'updated-token' }, 'PUT')).status, 204)
  const post = () => call('webhook/' + device.id, env.WEBHOOK_TOKEN, payload)
  assert.equal((await post()).status, 202)
  assert.equal((await post()).status, 410)
  assert.equal(grants, 1)
})

test('Worker rejects redirects without forwarding OAuth or FCM credentials', async t => {
  const { call, env, device } = fixture()
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    private_key_id: crypto.randomUUID(), client_email: 'test@example.org', project_id: 'notify-82a89'
  })
  await call('register', env.REGISTER_TOKEN, device)
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([new URL(url).hostname, options.redirect])
    if (requests.length === 2) return Response.json({ access_token: 'test', expires_in: 3600 })
    return Response.redirect('https://other.example/', 307)
  })
  const post = () => call('webhook/' + device.id, env.WEBHOOK_TOKEN, { title: 'Test' })
  const oauth = await post()
  assert.equal(oauth.status, 502)
  assert.deepEqual(await oauth.json(), { error: 'Firebase OAuth failed' })
  const fcm = await post()
  assert.equal(fcm.status, 502)
  assert.deepEqual(await fcm.json(), { error: 'FCM request failed' })
  assert.deepEqual(requests, [
    ['oauth2.googleapis.com', 'manual'],
    ['oauth2.googleapis.com', 'manual'],
    ['fcm.googleapis.com', 'manual']
  ])
})

test('malformed service account returns a safe configuration error', async () => {
  const { call, env, device } = fixture()
  await call('register', env.REGISTER_TOKEN, device)
  env.FIREBASE_SERVICE_ACCOUNT = 'invalid secret'
  const response = await call('webhook/' + device.id, env.WEBHOOK_TOKEN, {})
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'Invalid FIREBASE_SERVICE_ACCOUNT' })
})
