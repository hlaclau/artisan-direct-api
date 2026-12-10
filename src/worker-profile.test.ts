import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { app } from './app.ts'
import { db } from './db/index.ts'
import { account, session, user, workerProfile } from './db/schema.ts'

const suffix = crypto.randomUUID()
const emails = {
  customer: `profile-customer-${suffix}@example.com`,
  worker: `profile-worker-${suffix}@example.com`,
  failure: `profile-failure-${suffix}@example.com`,
}

const signup = (email: string, signupRole: 'customer' | 'worker') =>
  app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify({ name: 'Test', email, password: 'test-password', signupRole }),
  })

afterAll(async () => {
  const owners = await db
    .select({ id: user.id })
    .from(user)
    .where(inArray(user.email, Object.values(emails)))
  if (owners.length)
    await db.delete(workerProfile).where(
      inArray(
        workerProfile.userId,
        owners.map((owner) => owner.id),
      ),
    )
  await db.delete(user).where(inArray(user.email, Object.values(emails)))
})

describe('worker profile on email signup', () => {
  it('creates a customer without a worker profile and opens a session', async () => {
    const response = await signup(emails.customer, 'customer')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { user: { id: string; role: string } }
    expect(body.user.role).toBe('customer')
    expect(
      await db.select().from(workerProfile).where(eq(workerProfile.userId, body.user.id)),
    ).toHaveLength(0)
    expect(await db.select().from(session).where(eq(session.userId, body.user.id))).toHaveLength(1)
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session_token'))).toBe(
      true,
    )
  })

  it('creates exactly one pending worker profile with optional fields empty', async () => {
    const response = await signup(emails.worker, 'worker')
    expect(response.status).toBe(200)
    const body = (await response.json()) as { user: { id: string; role: string } }
    expect(body.user.role).toBe('worker')
    const profiles = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, body.user.id))
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({
      userId: body.user.id,
      validationStatus: 'pending',
      companyName: null,
      siret: null,
      country: 'France',
      serviceRadiusKm: 20,
    })
    expect(await db.select().from(account).where(eq(account.userId, body.user.id))).toHaveLength(1)
    expect(await db.select().from(session).where(eq(session.userId, body.user.id))).toHaveLength(1)
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session_token'))).toBe(
      true,
    )
    await expect(
      db.insert(workerProfile).values({ id: crypto.randomUUID(), userId: body.user.id }),
    ).rejects.toBeDefined()
  })

  it('rolls back signup if creating the profile fails', async () => {
    // Scope the injected failure to this test's synthetic user in the isolated database.
    await db.execute(
      sql.raw(`CREATE FUNCTION test_profile_failure_fn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM "user" WHERE id = NEW.user_id AND email LIKE 'profile-failure-%@example.com') THEN
          RAISE EXCEPTION 'injected profile failure';
        END IF;
        RETURN NEW;
      END;
    $$`),
    )
    await db.execute(
      sql`CREATE TRIGGER test_profile_failure_trigger BEFORE INSERT ON worker_profile FOR EACH ROW EXECUTE FUNCTION test_profile_failure_fn()`,
    )
    try {
      const response = await signup(emails.failure, 'worker')
      expect(response.status).toBeGreaterThanOrEqual(400)
      expect(
        response.headers.getSetCookie().some((cookie) => cookie.includes('session_token')),
      ).toBe(false)
      expect(await db.select().from(user).where(eq(user.email, emails.failure))).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER test_profile_failure_trigger ON worker_profile`)
      await db.execute(sql`DROP FUNCTION test_profile_failure_fn()`)
    }
  })
})
