import { eq } from 'drizzle-orm'
import { db } from '../db/index.ts'
import { intervention, trade, user } from '../db/schema.ts'

const email = 'client.demo@example.com'

const [existing] = await db.select().from(user).where(eq(user.email, email))
const customerId = existing?.id ?? crypto.randomUUID()
if (!existing) {
  await db.insert(user).values({
    id: customerId,
    name: 'Client Démo',
    email,
    emailVerified: true,
    role: 'customer',
  })
}

const trades = await db.select().from(trade)
if (trades.length === 0) throw new Error('No trades found: run db:migrate first')

const samples = [
  ['Fuite sous l’évier', 'Ça goutte sous l’évier de la cuisine.', 'urgent', 'submitted'],
  ['Prise électrique HS', 'Deux prises du salon ne marchent plus.', 'normal', 'quoted'],
  ['Peinture chambre', 'Repeindre une chambre de 12 m².', 'low', 'accepted'],
  ['Porte qui ferme mal', 'La porte d’entrée frotte au sol.', 'normal', 'scheduled'],
  ['Chaudière en panne', 'Plus d’eau chaude depuis hier.', 'urgent', 'completed'],
  ['Pose d’étagères', 'Pose de 3 étagères murales.', 'low', 'draft'],
] as const

await db.insert(intervention).values(
  samples.map(([title, description, urgency, status], i) => ({
    id: crypto.randomUUID(),
    customerId,
    tradeId: trades[i % trades.length]!.id,
    title,
    description,
    urgency,
    status,
    street: `${10 + i} rue de la Paix`,
    postalCode: '75002',
    city: 'Paris',
  })),
)

console.log(`Seeded ${samples.length} interventions for ${email}`)
process.exit(0)
