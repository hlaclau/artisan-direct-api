import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { app } from './app.ts'
import { db } from './db/index.ts'
import { user, workerProfile } from './db/schema.ts'

const email = `auth-test-${crypto.randomUUID()}@example.com`
const beforeHookSignUpEmail = `auth-before-hook-test-${crypto.randomUUID()}@example.com`
const beforeHookUpdateUserEmail = `auth-before-hook-test-${crypto.randomUUID()}@example.com`
const profileUpdateEmail = `auth-profile-update-test-${crypto.randomUUID()}@example.com`
const changeEmailSource = `auth-change-email-source-${crypto.randomUUID()}@example.com`
const changeEmailTarget = `auth-change-email-target-${crypto.randomUUID()}@example.com`
const changePasswordEmail = `auth-change-password-${crypto.randomUUID()}@example.com`
const deleteAccountEmail = `auth-delete-account-${crypto.randomUUID()}@example.com`
const maliciousRoleEmail = `auth-role-test-${crypto.randomUUID()}@example.com`
const password = 'correct-horse-battery'
const updatedPassword = 'correct-horse-battery-new'

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  app.request(`/api/auth${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
      ...headers,
    },
    body: JSON.stringify(body),
  })

afterAll(async () => {
  await db
    .delete(user)
    .where(
      inArray(user.email, [
        email,
        beforeHookSignUpEmail,
        beforeHookUpdateUserEmail,
        maliciousRoleEmail,
      ]),
    )
})

describe('auth', () => {
  it('signs up a user with email and password', async () => {
    const res = await post('/sign-up/email', {
      email,
      password,
      name: 'Test',
      signupRole: 'customer',
    })
    const body = (await res.json()) as { user: { email: string } }

    expect(res.status).toBe(200)
    expect(body.user.email).toBe(email)
  })

  it('rejects a duplicate email', async () => {
    const res = await post('/sign-up/email', {
      email,
      password,
      name: 'Test',
      signupRole: 'customer',
    })

    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' })
  })

  it('rejects an invalid email', async () => {
    const res = await post('/sign-up/email', {
      email: 'not-an-email',
      password,
      name: 'Test',
      signupRole: 'customer',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('rejects a password shorter than eight characters', async () => {
    const res = await post('/sign-up/email', {
      email: `short-${crypto.randomUUID()}@example.com`,
      password: '1234567',
      name: 'Test',
      signupRole: 'customer',
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'PASSWORD_TOO_SHORT' })
  })

  it('does not allow an admin role alongside a valid signupRole', async () => {
    const res = await post('/sign-up/email', {
      email: maliciousRoleEmail,
      password,
      name: 'Test',
      signupRole: 'customer',
      role: 'admin',
    })
    const users = await db.select().from(user).where(eq(user.email, maliciousRoleEmail))
    expect(users.every((record) => record.role !== 'admin')).toBe(true)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ code: 'FIELD_NOT_ALLOWED' })
  })

  it('rejects a wrong password', async () => {
    const res = await post('/sign-in/email', { email, password: 'wrong-password' })

    expect(res.status).toBe(401)
  })

  it('signs in and resolves the session from the cookie', async () => {
    const signIn = await post('/sign-in/email', { email, password })
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    expect(signIn.status).toBe(200)
    expect(cookie).not.toBe('')

    const res = await app.request('/api/auth/get-session', { headers: { cookie } })
    const body = (await res.json()) as { user: { email: string } }

    expect(res.status).toBe(200)
    expect(body.user.email).toBe(email)
  })

  it('returns no session without a cookie', async () => {
    const res = await app.request('/api/auth/get-session')

    expect(await res.json()).toBeNull()
  })

  it('returns 400 when the role is not in SIGNUP_ROLES', async () => {
    const res = await post('/sign-up/email', {
      email: beforeHookSignUpEmail,
      password,
      name: 'Test',
      signupRole: 'admin',
    })

    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({
      message: "signupRole is required and must be 'customer' or 'worker'",
    })

    const rows = await db.select().from(user).where(eq(user.email, beforeHookSignUpEmail))
    expect(rows).toHaveLength(0)
  })

  it('accepts a role listed in SIGNUP_ROLES', async () => {
    const res = await post('/sign-up/email', {
      email: beforeHookSignUpEmail,
      password,
      name: 'Test',
      signupRole: 'customer',
    })

    expect(res.status).toBe(200)
  })
})

describe('/update-user', () => {
  afterAll(async () => {
    await db.delete(user).where(eq(user.email, profileUpdateEmail))
  })

  it('updates the authenticated user name', async () => {
    const signUp = await post('/sign-up/email', {
      email: profileUpdateEmail,
      password,
      name: 'Alice Martin',
      signupRole: 'customer',
    })
    const cookie = signUp.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    const res = await post('/update-user', { name: 'Alicia Martin' }, { cookie })
    const session = await app.request('/api/auth/get-session', { headers: { cookie } })
    const body = (await session.json()) as { user: { name: string } }

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ status: true })
    expect(body.user.name).toBe('Alicia Martin')
  })

  it('returns 403 when the body contains a role', async () => {
    const signUp = await post('/sign-up/email', {
      email: beforeHookUpdateUserEmail,
      password,
      name: 'Test',
      signupRole: 'customer',
    })
    const cookie = signUp.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')

    expect(signUp.status).toBe(200)
    expect(cookie).not.toBe('')
    const session = await app.request('/api/auth/get-session', { headers: { cookie } })
    expect((await session.json()) as unknown).toMatchObject({
      user: { email: beforeHookUpdateUserEmail },
    })

    const res = await post('/update-user', { role: 'admin' }, { cookie })

    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ message: 'Role cannot be changed here' })
  })
})

describe('/change-email', () => {
  afterAll(async () => {
    await db.delete(user).where(eq(user.email, changeEmailSource))
    await db.delete(user).where(eq(user.email, changeEmailTarget))
  })

  it('updates an unverified email directly and refreshes the session', async () => {
    const signUp = await post('/sign-up/email', {
      email: changeEmailSource,
      password,
      name: 'Alice Martin',
      signupRole: 'customer',
    })
    const cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')

    const response = await post('/change-email', { newEmail: changeEmailTarget }, { cookie })
    const updatedCookies = response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const sessionResponse = await app.request('/api/auth/get-session', {
      headers: { cookie: updatedCookies || cookie },
    })
    const session = (await sessionResponse.json()) as {
      user: { email: string; emailVerified: boolean }
    }

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: true })
    expect(session.user.email).toBe(changeEmailTarget)
    expect(session.user.emailVerified).toBe(false)
  })
})

describe('/change-password', () => {
  afterAll(async () => {
    await db.delete(user).where(eq(user.email, changePasswordEmail))
  })

  it('requires the current password and accepts the new password', async () => {
    const signUp = await post('/sign-up/email', {
      email: changePasswordEmail,
      password,
      name: 'Alice Martin',
      signupRole: 'customer',
    })
    const cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')

    const rejected = await post(
      '/change-password',
      { currentPassword: 'wrong-password', newPassword: updatedPassword },
      { cookie },
    )
    expect(rejected.status).toBe(400)

    const response = await post(
      '/change-password',
      { currentPassword: password, newPassword: updatedPassword },
      { cookie },
    )
    const oldPasswordSignIn = await post('/sign-in/email', {
      email: changePasswordEmail,
      password,
    })
    const newPasswordSignIn = await post('/sign-in/email', {
      email: changePasswordEmail,
      password: updatedPassword,
    })

    expect(response.status).toBe(200)
    expect(oldPasswordSignIn.status).toBe(401)
    expect(newPasswordSignIn.status).toBe(200)
  })
})

describe('/delete-user', () => {
  afterAll(async () => {
    await db.delete(user).where(eq(user.email, deleteAccountEmail))
  })

  it('deletes the user and linked artisan profile so the account cannot sign in again', async () => {
    const signUp = await post('/sign-up/email', {
      email: deleteAccountEmail,
      password,
      name: 'Test Artisan',
      signupRole: 'worker',
    })
    const signUpBody = (await signUp.json()) as { user: { id: string } }
    const cookie = signUp.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const [createdProfile] = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.userId, signUpBody.user.id))
    if (!createdProfile) throw new Error('Worker profile was not created on signup')
    const workerId = createdProfile.id

    const response = await post('/delete-user', {}, { cookie })
    const body = await response.json()
    const deletedUsers = await db.select().from(user).where(eq(user.email, deleteAccountEmail))
    const deletedProfiles = await db
      .select()
      .from(workerProfile)
      .where(eq(workerProfile.id, workerId))
    const session = await app.request('/api/auth/get-session', { headers: { cookie } })
    const signIn = await post('/sign-in/email', { email: deleteAccountEmail, password })

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ success: true, message: 'User deleted' })
    expect(deletedUsers).toHaveLength(0)
    expect(deletedProfiles).toHaveLength(0)
    expect(await session.json()).toBeNull()
    expect(signIn.status).toBe(401)
  })
})
