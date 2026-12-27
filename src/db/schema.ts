import { relations } from 'drizzle-orm'
import {
  pgTable,
  pgEnum,
  text,
  timestamp,
  boolean,
  index,
  integer,
  numeric,
  time,
  varchar,
  unique,
  date,
} from 'drizzle-orm/pg-core'

/* -------------------------------------------------------------------------- */
/*                                 Auth tables                                */
/* -------------------------------------------------------------------------- */

export const user = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  role: text('role'),
  banned: boolean('banned').default(false),
  banReason: text('ban_reason'),
  banExpires: timestamp('ban_expires'),
})

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    impersonatedBy: text('impersonated_by'),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
)

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('account_userId_idx').on(table.userId)],
)

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
)

/* -------------------------------------------------------------------------- */
/*                                    Enums                                   */
/* -------------------------------------------------------------------------- */

export const pricingType = pgEnum('pricing_type', [
  'fixed',
  'hourly',
  'daily',
  'per_unit',
  'starting_at',
  'quote',
])

export const documentType = pgEnum('document_type', [
  'kbis',
  'identity',
  'insurance',
  'professional_certification',
  'other',
])

export const documentStatus = pgEnum('document_status', ['pending', 'verified', 'rejected'])

export const offeringUnit = pgEnum('offering_unit', [
  'hour',
  'day',
  'job',
  'square_meter',
  'meter',
  'unit',
])

export const interventionStatus = pgEnum('intervention_status', [
  'draft',
  'submitted',
  'quoted',
  'accepted',
  'scheduled',
  'in_progress',
  'completed',
  'paid',
  'cancelled',
])

export const interventionUrgency = pgEnum('intervention_urgency', ['low', 'normal', 'urgent'])

export const submissionStatus = pgEnum('submission_status', [
  'pending',
  'quoted',
  'accepted',
  'declined',
])

export const quoteStatus = pgEnum('quote_status', [
  'draft',
  'sent',
  'accepted',
  'declined',
  'expired',
])

/* -------------------------------------------------------------------------- */
/*                                Worker tables                               */
/* -------------------------------------------------------------------------- */

export const workerProfile = pgTable('worker_profile', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => user.id),

  // Company information
  companyName: text('company_name'),
  siret: varchar('siret', { length: 14 }).unique(),
  phone: text('phone'),
  description: text('description'),

  // Company address
  address: text('address'),
  postalCode: text('postal_code'),
  city: text('city'),
  country: text('country').notNull().default('France'),

  // Working area
  departureAddress: text('departure_address'),
  departurePostalCode: text('departure_postal_code'),
  departureCity: text('departure_city'),
  departureLatitude: numeric('departure_latitude', { precision: 10, scale: 7 }),
  departureLongitude: numeric('departure_longitude', {
    precision: 10,
    scale: 7,
  }),
  serviceRadiusKm: integer('service_radius_km').notNull().default(20),

  validationStatus: text('validation_status').notNull().default('pending'),
  validationReason: text('validation_reason'),

  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
})

export const workerPhotos = pgTable(
  'worker_photos',
  {
    id: text('id').primaryKey(),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    fileUrl: text('file_url').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('worker_photos_workerId_idx').on(table.workerId)],
)

// Recurring weekly availability
export const workerAvailabilities = pgTable(
  'worker_availabilities',
  {
    id: text('id').primaryKey(),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),

    // 0 = Monday, 6 = Sunday
    dayOfWeek: integer('day_of_week').notNull(),

    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),

    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('worker_availabilities_workerId_dayOfWeek_idx').on(table.workerId, table.dayOfWeek),
  ],
)

// Legal and professional documents
export const workerDocuments = pgTable(
  'worker_documents',
  {
    id: text('id').primaryKey(),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),

    type: documentType('type').notNull(),
    name: text('name').notNull(),

    // File stored externally (S3, Cloudflare R2, etc.)
    fileUrl: text('file_url').notNull(),
    mimeType: text('mime_type').notNull(),

    status: documentStatus('status').notNull().default('pending'),

    expiresAt: timestamp('expires_at'),
    verifiedAt: timestamp('verified_at'),
    rejectionReason: text('rejection_reason'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index('worker_documents_workerId_idx').on(table.workerId),
    index('worker_documents_workerId_type_idx').on(table.workerId, table.type),
  ],
)

// Services offered by the worker
export const workerServices = pgTable(
  'worker_services',
  {
    id: text('id').primaryKey(),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),
    description: text('description'),
    job: text('job'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('worker_services_workerId_idx').on(table.workerId)],
)

// Pricing for services
export const workerServicePrices = pgTable('worker_service_prices', {
  id: text('id').primaryKey(),
  serviceId: text('service_id')
    .notNull()
    .references(() => workerServices.id, { onDelete: 'cascade' }),

  pricingType: pricingType('pricing_type').notNull(),
  amount: numeric('amount', { precision: 10, scale: 2 }),
  currency: varchar('currency', { length: 3 }).notNull().default('EUR'),

  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at')
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
})

/* -------------------------------------------------------------------------- */
/*                             Intervention tables                            */
/* -------------------------------------------------------------------------- */

// Reference list of trades a customer can request an intervention for
export const trade = pgTable('trade', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
})

export const intervention = pgTable(
  'intervention',
  {
    id: text('id').primaryKey(),
    customerId: text('customer_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    tradeId: text('trade_id')
      .notNull()
      .references(() => trade.id),

    title: text('title').notNull(),
    description: text('description').notNull(),
    urgency: interventionUrgency('urgency').notNull().default('normal'),

    street: text('street').notNull(),
    postalCode: varchar('postal_code', { length: 5 }).notNull(),
    city: text('city').notNull(),
    latitude: numeric('latitude', { precision: 10, scale: 7 }),
    longitude: numeric('longitude', { precision: 10, scale: 7 }),

    status: interventionStatus('status').notNull().default('draft'),

    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index('intervention_customerId_idx').on(table.customerId),
    index('intervention_status_idx').on(table.status),
  ],
)

// One row per artisan an intervention request was sent to
export const interventionSubmission = pgTable(
  'intervention_submission',
  {
    id: text('id').primaryKey(),
    interventionId: text('intervention_id')
      .notNull()
      .references(() => intervention.id, { onDelete: 'cascade' }),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),
    status: submissionStatus('status').notNull().default('pending'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique('intervention_submission_intervention_worker_unique').on(
      table.interventionId,
      table.workerId,
    ),
    index('intervention_submission_workerId_idx').on(table.workerId),
  ],
)

/* -------------------------------------------------------------------------- */
/*                                Quote tables                                */
/* -------------------------------------------------------------------------- */

// An artisan's quote for an intervention request sent to them
export const quote = pgTable(
  'quote',
  {
    id: text('id').primaryKey(),
    interventionId: text('intervention_id')
      .notNull()
      .references(() => intervention.id, { onDelete: 'cascade' }),
    workerId: text('worker_id')
      .notNull()
      .references(() => workerProfile.id, { onDelete: 'cascade' }),
    message: text('message'),
    validUntil: date('valid_until', { mode: 'string' }).notNull(),
    // Amount in euro cents, computed from the lines
    totalCents: integer('total_cents').notNull(),
    status: quoteStatus('status').notNull().default('draft'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at')
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    unique('quote_intervention_worker_unique').on(table.interventionId, table.workerId),
    index('quote_workerId_idx').on(table.workerId),
    index('quote_status_idx').on(table.status),
  ],
)

export const quoteLine = pgTable(
  'quote_line',
  {
    id: text('id').primaryKey(),
    quoteId: text('quote_id')
      .notNull()
      .references(() => quote.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    label: text('label').notNull(),
    quantity: numeric('quantity', { precision: 10, scale: 2 }).notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (table) => [index('quote_line_quoteId_idx').on(table.quoteId)],
)

/* -------------------------------------------------------------------------- */
/*                                  Relations                                 */
/* -------------------------------------------------------------------------- */

export const userRelations = relations(user, ({ one, many }) => ({
  sessions: many(session),
  accounts: many(account),
  workerProfile: one(workerProfile),
}))

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}))

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}))

export const workerProfileRelations = relations(workerProfile, ({ one, many }) => ({
  user: one(user, {
    fields: [workerProfile.userId],
    references: [user.id],
  }),
  photos: many(workerPhotos),
  availabilities: many(workerAvailabilities),
  documents: many(workerDocuments),
  services: many(workerServices),
}))

export const workerPhotosRelations = relations(workerPhotos, ({ one }) => ({
  worker: one(workerProfile, {
    fields: [workerPhotos.workerId],
    references: [workerProfile.id],
  }),
}))

export const workerAvailabilitiesRelations = relations(workerAvailabilities, ({ one }) => ({
  worker: one(workerProfile, {
    fields: [workerAvailabilities.workerId],
    references: [workerProfile.id],
  }),
}))

export const workerDocumentsRelations = relations(workerDocuments, ({ one }) => ({
  worker: one(workerProfile, {
    fields: [workerDocuments.workerId],
    references: [workerProfile.id],
  }),
}))

export const workerServicesRelations = relations(workerServices, ({ one, many }) => ({
  worker: one(workerProfile, {
    fields: [workerServices.workerId],
    references: [workerProfile.id],
  }),
  prices: many(workerServicePrices),
}))

export const workerServicePricesRelations = relations(workerServicePrices, ({ one }) => ({
  service: one(workerServices, {
    fields: [workerServicePrices.serviceId],
    references: [workerServices.id],
  }),
}))

export const interventionRelations = relations(intervention, ({ one, many }) => ({
  customer: one(user, {
    fields: [intervention.customerId],
    references: [user.id],
  }),
  trade: one(trade, {
    fields: [intervention.tradeId],
    references: [trade.id],
  }),
  submissions: many(interventionSubmission),
}))

export const interventionSubmissionRelations = relations(interventionSubmission, ({ one }) => ({
  intervention: one(intervention, {
    fields: [interventionSubmission.interventionId],
    references: [intervention.id],
  }),
  worker: one(workerProfile, {
    fields: [interventionSubmission.workerId],
    references: [workerProfile.id],
  }),
}))

export const quoteRelations = relations(quote, ({ one, many }) => ({
  intervention: one(intervention, {
    fields: [quote.interventionId],
    references: [intervention.id],
  }),
  worker: one(workerProfile, {
    fields: [quote.workerId],
    references: [workerProfile.id],
  }),
  lines: many(quoteLine),
}))

export const quoteLineRelations = relations(quoteLine, ({ one }) => ({
  quote: one(quote, {
    fields: [quoteLine.quoteId],
    references: [quote.id],
  }),
}))
