import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { app } from '../../app.ts'
import { db } from '../../db/index.ts'
import { user } from '../../db/schema.ts'

const tag = randomUUID()
const email = `profile-photo-${tag}@example.com`
const password = 'correct-horse-battery'
const uploadsDirectory = join(tmpdir(), `artisan-profile-photo-${tag}`)
const previousUploadsDirectory = process.env.UPLOADS_DIRECTORY
let pngBytes: Uint8Array<ArrayBuffer>
let jpegBytes: Uint8Array<ArrayBuffer>
let cookie = ''

const postAuth = (path: string, body: unknown) =>
  app.request(`/api/auth${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:3000',
    },
    body: JSON.stringify(body),
  })

const uploadPhoto = (file: File, sessionCookie = cookie, origin = 'http://localhost:5173') => {
  const formData = new FormData()
  formData.set('file', file)
  return app.request('/api/profile/avatar', {
    method: 'POST',
    headers: { origin, cookie: sessionCookie },
    body: formData,
  })
}

beforeAll(async () => {
  process.env.UPLOADS_DIRECTORY = uploadsDirectory
  const image = {
    create: {
      width: 2,
      height: 2,
      channels: 4 as const,
      background: { r: 120, g: 80, b: 60, alpha: 1 },
    },
  }
  pngBytes = Uint8Array.from(await sharp(image).png().toBuffer())
  jpegBytes = Uint8Array.from(await sharp(image).jpeg().toBuffer())
  const signUp = await postAuth('/sign-up/email', {
    email,
    password,
    name: 'Alice Martin',
    signupRole: 'customer',
  })
  if (signUp.status !== 200) {
    throw new Error(`Could not create profile photo test user: ${signUp.status}`)
  }
  cookie = signUp.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
})

afterAll(async () => {
  await db.delete(user).where(eq(user.email, email))
  await rm(uploadsDirectory, { recursive: true, force: true })
  if (previousUploadsDirectory === undefined) {
    delete process.env.UPLOADS_DIRECTORY
  } else {
    process.env.UPLOADS_DIRECTORY = previousUploadsDirectory
  }
})

describe('/api/profile/avatar', () => {
  it('requires an authenticated session', async () => {
    const response = await uploadPhoto(
      new File([pngBytes], 'avatar.png', { type: 'image/png' }),
      '',
    )
    expect(response.status).toBe(401)
  })

  it('rejects uploads from an untrusted origin', async () => {
    const response = await uploadPhoto(
      new File([pngBytes], 'avatar.png', { type: 'image/png' }),
      cookie,
      'https://untrusted.example',
    )
    expect(response.status).toBe(403)
  })

  it('rejects a file whose actual image type does not match its MIME type', async () => {
    const response = await uploadPhoto(new File([pngBytes], 'avatar.jpg', { type: 'image/jpeg' }))
    expect(response.status).toBe(415)
  })

  it('rejects malformed image data even when it has a valid image MIME type', async () => {
    const invalidPng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const response = await uploadPhoto(new File([invalidPng], 'broken.png', { type: 'image/png' }))
    expect(response.status).toBe(415)
  })

  it('stores, serves, and replaces the authenticated user profile photo', async () => {
    const appendedPayload = new TextEncoder().encode('<script>not-image-data</script>')
    const polyglot = new Uint8Array(pngBytes.length + appendedPayload.length)
    polyglot.set(pngBytes)
    polyglot.set(appendedPayload, pngBytes.length)
    const firstUpload = await uploadPhoto(new File([polyglot], 'avatar.png', { type: 'image/png' }))
    expect(firstUpload.status).toBe(200)
    const firstResult = (await firstUpload.json()) as { image: string }

    const firstImage = await app.request(firstResult.image)
    expect(firstImage.status).toBe(200)
    expect(firstImage.headers.get('content-type')).toBe('image/webp')
    const normalizedImage = new Uint8Array(await firstImage.arrayBuffer())
    expect((await sharp(normalizedImage).metadata()).format).toBe('webp')
    expect(Buffer.from(normalizedImage).includes(Buffer.from('<script>'))).toBe(false)

    const replacement = await uploadPhoto(
      new File([jpegBytes], 'avatar.jpg', { type: 'image/jpeg' }),
    )
    expect(replacement.status).toBe(200)
    const replacementResult = (await replacement.json()) as { image: string }
    expect(replacementResult.image).not.toBe(firstResult.image)
    expect((await app.request(firstResult.image)).status).toBe(404)

    const [updatedUser] = await db
      .select({ image: user.image })
      .from(user)
      .where(eq(user.email, email))
    expect(updatedUser.image).toBe(replacementResult.image)

    const sessionResponse = await app.request('/api/auth/get-session', {
      headers: { cookie },
    })
    const session = (await sessionResponse.json()) as { user: { image: string } }
    expect(session.user.image).toBe(replacementResult.image)
  })
})
