import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { app } from './app.ts'
import { db } from './db/index.ts'
import { account, user, workerProfile } from './db/schema.ts'

const suffix = crypto.randomUUID()
const emails: string[] = []
const origin = 'http://localhost:5173'
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')

async function googleSignIn(email: string, googleId: string) {
  const token = `${b64({ alg: 'none' })}.${b64({ sub: googleId, email, email_verified: true, name: 'Google Test' })}.sig`
  const realFetch = globalThis.fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    String(input).startsWith('https://oauth2.googleapis.com/token')
      ? Promise.resolve(
          Response.json({ access_token: 'test-token', id_token: token, token_type: 'Bearer' }),
        )
      : realFetch(input, init),
  )
  const start = await app.request('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ provider: 'google', callbackURL: 'http://localhost:5173/' }),
  })
  const { url } = (await start.json()) as { url: string }
  const state = new URL(url).searchParams.get('state')
  const callback = await app.request(`/api/auth/callback/google?code=test&state=${state}`, {
    headers: { cookie: cookies(start) },
  })
  vi.restoreAllMocks()
  return callback
}

async function createGoogle(label: string) {
  const email = `${label}-${suffix}@example.com`
  emails.push(email)
  const callback = await googleSignIn(email, `${label}-${suffix}`)
  expect(callback.status).toBe(302)
  const cookie = cookies(callback)
  const [created] = await db.select().from(user).where(eq(user.email, email))
  expect(created).toBeDefined()
  return { cookie, created, email }
}

function choose(cookie: string, role: string, requestOrigin = origin) {
  return app.request('/api/me/role', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', origin: requestOrigin, cookie },
    body: JSON.stringify({ role }),
  })
}

afterEach(() => vi.restoreAllMocks())
afterAll(async () => {
  if (emails.length) {
    const owners = await db.select({ id: user.id }).from(user).where(inArray(user.email, emails))
    if (owners.length)
      await db.delete(workerProfile).where(
        inArray(
          workerProfile.userId,
          owners.map((owner) => owner.id),
        ),
      )
    await db.delete(user).where(inArray(user.email, emails))
  }
})

describe('Google role selection', () => {
  it('preserves an unchosen role on a subsequent Google login', async () => {
    const { email, created } = await createGoogle('unfinished')
    const callback = await googleSignIn(email, `unfinished-${suffix}`)
    expect(cookies(callback)).toContain('session_token')
    expect((await db.select().from(user).where(eq(user.id, created.id)))[0].role).toBeNull()
    expect((await choose(cookies(callback), 'client')).status).toBe(200)
  })
  it('creates a new user without a role, accepts client once and preserves it on Google login', async () => {
    const { cookie, created, email } = await createGoogle('client')
    expect(created.role).toBeNull()
    const response = await choose(cookie, 'client')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      id: created.id,
      name: 'Google Test',
      role: 'client',
      validationStatus: null,
    })
    expect(
      await db.select().from(workerProfile).where(eq(workerProfile.userId, created.id)),
    ).toHaveLength(0)
    expect((await choose(cookie, 'artisan')).status).toBe(409)
    const callback = await googleSignIn(email, `client-${suffix}`)
    expect(cookies(callback)).toContain('session_token')
    expect((await db.select().from(user).where(eq(user.id, created.id)))[0].role).toBe('customer')
  })

  it('allows an artisan choice and creates one pending profile', async () => {
    const { cookie, created } = await createGoogle('artisan')
    expect((await choose(cookie, 'artisan')).status).toBe(200)
    expect(
      await db.select().from(workerProfile).where(eq(workerProfile.userId, created.id)),
    ).toMatchObject([{ validationStatus: 'pending' }])
    expect((await db.select().from(user).where(eq(user.id, created.id)))[0].role).toBe('worker')
  })

  it('finalizes the initial Google artisan profile without changing its id', async () => {
    const { cookie, created } = await createGoogle('finalize')
    expect((await choose(cookie, 'artisan')).status).toBe(200)
    const [initial] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, created.id))
    const response = await app.request('/api/artisans', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({
        companyName: 'Google Artisan',
        siret: '12345678901234',
        phone: '0612345678',
        address: '1 rue',
        postalCode: '75001',
        city: 'Paris',
        departureAddress: '1 rue',
        departurePostalCode: '75001',
        departureCity: 'Paris',
      }),
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ id: initial.id, validationStatus: 'pending' })
  })

  it('rejects unauthenticated, forbidden roles and untrusted origins', async () => {
    expect((await choose('', 'client')).status).toBe(401)
    const { cookie, created } = await createGoogle('security')
    expect((await choose(cookie, 'admin')).status).toBe(400)
    expect((await choose(cookie, 'other')).status).toBe(400)
    expect((await choose(cookie, 'client', 'https://evil.example')).status).toBe(403)
    const missingOrigin = await app.request('/api/me/role', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ role: 'client' }),
    })
    expect(missingOrigin.status).toBe(403)
    const spoof = await app.request('/api/me/role', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', origin, cookie },
      body: JSON.stringify({ role: 'client', userId: 'another-user' }),
    })
    expect(spoof.status).toBe(400)
    expect((await db.select().from(user).where(eq(user.id, created.id)))[0].role).toBeNull()
  })

  it('allows only one concurrent choice', async () => {
    const { cookie, created } = await createGoogle('concurrent')
    const responses = await Promise.all([choose(cookie, 'artisan'), choose(cookie, 'artisan')])
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409])
    expect(
      await db.select().from(workerProfile).where(eq(workerProfile.userId, created.id)),
    ).toHaveLength(1)
  })

  it('rolls back the role if profile creation fails', async () => {
    const { cookie, created } = await createGoogle('failure')
    const constraint = sql.raw(`CHECK (user_id <> '${created.id.replaceAll("'", "''")}') NOT VALID`)
    await db.execute(sql`ALTER TABLE worker_profile ADD CONSTRAINT test_role_failure ${constraint}`)
    try {
      expect((await choose(cookie, 'artisan')).status).toBe(500)
      expect((await db.select().from(user).where(eq(user.id, created.id)))[0].role).toBeNull()
      expect(
        await db.select().from(workerProfile).where(eq(workerProfile.userId, created.id)),
      ).toHaveLength(0)
    } finally {
      await db.execute(sql`ALTER TABLE worker_profile DROP CONSTRAINT test_role_failure`)
    }
  })

  it('preserves an existing verified email account role when linking Google', async () => {
    const email = `existing-${suffix}@example.com`
    emails.push(email)
    const signup = await app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({
        name: 'Existing',
        email,
        password: 'test-password',
        signupRole: 'customer',
      }),
    })
    expect(signup.status).toBe(200)
    const [existing] = await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, email))
      .returning()
    const callback = await googleSignIn(email, `existing-${suffix}`)
    expect(cookies(callback)).toContain('session_token')
    expect((await db.select().from(user).where(eq(user.id, existing.id)))[0].role).toBe('customer')
    expect(
      await db
        .select()
        .from(account)
        .where(and(eq(account.userId, existing.id), eq(account.providerId, 'google'))),
    ).toHaveLength(1)
    expect((await choose(cookies(callback), 'artisan')).status).toBe(409)
  })

  it('does not link Google to an unverified email account', async () => {
    const email = `unverified-${suffix}@example.com`
    emails.push(email)
    const signup = await app.request('/api/auth/sign-up/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({
        name: 'Existing',
        email,
        password: 'test-password',
        signupRole: 'customer',
      }),
    })
    expect(signup.status).toBe(200)
    const [existing] = await db.select().from(user).where(eq(user.email, email))
    const callback = await googleSignIn(email, `unverified-${suffix}`)
    expect(cookies(callback)).not.toContain('session_token')
    expect(
      await db
        .select()
        .from(account)
        .where(and(eq(account.userId, existing.id), eq(account.providerId, 'google'))),
    ).toHaveLength(0)
    expect((await db.select().from(user).where(eq(user.id, existing.id)))[0].role).toBe('customer')
  })
})
