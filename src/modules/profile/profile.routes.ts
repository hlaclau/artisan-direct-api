import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
import { auth } from '../../auth.ts'
import { trustedOrigin } from '../../config.ts'
import { db } from '../../db/index.ts'
import { user } from '../../db/schema.ts'
import { requireAuth } from '../../middlewares/require-auth.ts'

const MAX_AVATAR_SIZE = 5 * 1024 * 1024
const MAX_AVATAR_PIXELS = 16_000_000
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const
const AVATAR_FILENAME_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(?:jpg|png|webp)$/
const AVATAR_PATH_PREFIX = '/api/profile/avatar/'

type ProfileEnv = {
  Variables: {
    session: typeof auth.$Infer.Session | null
  }
}

const errorSchema = z.object({ message: z.string() })
const avatarSchema = z.object({ image: z.string() })
const avatarFilenameSchema = z.object({
  filename: z.string().regex(AVATAR_FILENAME_PATTERN),
})
const uploadAvatarSchema = z.object({
  file: z
    .file()
    .max(MAX_AVATAR_SIZE)
    .mime([...ALLOWED_IMAGE_TYPES])
    .openapi({ type: 'string', format: 'binary' }),
})

const uploadAvatarRoute = createRoute({
  method: 'post',
  path: '/avatar',
  tags: ['Profile'],
  summary: 'Upload or replace the current user profile photo',
  request: {
    body: {
      required: true,
      content: { 'multipart/form-data': { schema: uploadAvatarSchema } },
    },
  },
  responses: {
    200: {
      description: 'Profile photo updated',
      content: { 'application/json': { schema: avatarSchema } },
    },
    400: {
      description: 'Invalid image upload',
      content: { 'application/json': { schema: errorSchema } },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: errorSchema } },
    },
    403: {
      description: 'Origin not allowed',
      content: { 'application/json': { schema: errorSchema } },
    },
    404: {
      description: 'User not found',
      content: { 'application/json': { schema: errorSchema } },
    },
    413: {
      description: 'Image is too large',
      content: { 'application/json': { schema: errorSchema } },
    },
    415: {
      description: 'Unsupported image format',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

const getAvatarRoute = createRoute({
  method: 'get',
  path: '/avatar/{filename}',
  tags: ['Profile'],
  summary: 'Get a profile photo',
  request: { params: avatarFilenameSchema },
  responses: {
    200: {
      description: 'Profile photo',
      content: {
        'image/jpeg': { schema: z.string().openapi({ format: 'binary' }) },
        'image/png': { schema: z.string().openapi({ format: 'binary' }) },
        'image/webp': { schema: z.string().openapi({ format: 'binary' }) },
      },
    },
    404: {
      description: 'Profile photo not found',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

function expectedImageFormat(mimeType: string) {
  switch (mimeType) {
    case 'image/jpeg':
      return 'jpeg'
    case 'image/png':
      return 'png'
    case 'image/webp':
      return 'webp'
    default:
      return null
  }
}

async function normalizeAvatar(file: File) {
  const expectedFormat = expectedImageFormat(file.type)
  if (!expectedFormat) return null

  const input = Buffer.from(await file.arrayBuffer())
  try {
    const image = sharp(input, {
      failOn: 'warning',
      limitInputPixels: MAX_AVATAR_PIXELS,
    })
    const metadata = await image.metadata()
    if (metadata.format !== expectedFormat || !metadata.width || !metadata.height) return null

    return await image
      .rotate()
      .resize({
        width: 512,
        height: 512,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 85 })
      .toBuffer()
  } catch {
    return null
  }
}

function avatarDirectory() {
  return join(resolve(process.env.UPLOADS_DIRECTORY ?? 'uploads'), 'profile-photos')
}

function isErrorCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

function previousAvatarFilename(image: string | null | undefined) {
  if (!image?.startsWith(AVATAR_PATH_PREFIX)) return null
  const filename = image.slice(AVATAR_PATH_PREFIX.length)
  return AVATAR_FILENAME_PATTERN.test(filename) ? filename : null
}

export const profileRouter = new OpenAPIHono<ProfileEnv>()

const requireTrustedOrigin = createMiddleware<ProfileEnv>(async (c, next) => {
  if (c.req.header('origin') !== trustedOrigin) {
    return c.json({ message: 'Origin not allowed.' }, 403)
  }
  await next()
})

profileRouter.use(
  '/avatar',
  requireTrustedOrigin,
  requireAuth,
  bodyLimit({
    maxSize: MAX_AVATAR_SIZE + 128 * 1024,
    onError: (c) => c.json({ message: 'Image exceeds the 5 MB limit.' }, 413),
  }),
)

profileRouter.openapi(uploadAvatarRoute, async (c) => {
  const { file } = c.req.valid('form')
  const session = c.get('session')
  if (!session) return c.json({ message: 'Authentication required.' }, 401)

  const imageBytes = await normalizeAvatar(file)
  if (!imageBytes) {
    return c.json({ message: 'Upload a valid JPEG, PNG, or WebP image.' }, 415)
  }

  const directory = avatarDirectory()
  await mkdir(directory, { recursive: true })
  const filename = `${randomUUID()}.webp`
  const imagePath = `${AVATAR_PATH_PREFIX}${filename}`
  const absolutePath = join(directory, filename)
  await writeFile(absolutePath, imageBytes, { flag: 'wx' })

  let updatedUser: { id: string } | undefined
  try {
    ;[updatedUser] = await db
      .update(user)
      .set({ image: imagePath })
      .where(eq(user.id, session.user.id))
      .returning({ id: user.id })
  } catch (error) {
    try {
      await unlink(absolutePath)
    } catch (cleanupError) {
      console.error('Failed to remove an unreferenced profile photo.', cleanupError)
    }
    throw error
  }

  if (!updatedUser) {
    await unlink(absolutePath)
    return c.json({ message: 'User not found.' }, 404)
  }

  const oldFilename = previousAvatarFilename(session.user.image)
  if (oldFilename) {
    try {
      await unlink(join(directory, oldFilename))
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) {
        console.error('Failed to remove the previous profile photo.', error)
      }
    }
  }

  return c.json({ image: imagePath }, 200)
})

profileRouter.openapi(getAvatarRoute, async (c) => {
  const { filename } = c.req.valid('param')
  const format = filename.endsWith('.jpg')
    ? 'image/jpeg'
    : filename.endsWith('.png')
      ? 'image/png'
      : 'image/webp'

  let image: Buffer
  try {
    image = await readFile(join(avatarDirectory(), filename))
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) {
      return c.json({ message: 'Profile photo not found.' }, 404)
    }
    throw error
  }

  const imageBytes = new Uint8Array(image.length)
  imageBytes.set(image)
  return c.body(imageBytes, 200, {
    'Content-Type': format,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  })
})
