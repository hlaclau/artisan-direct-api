# Domain model (ADP-25, ADP-33, ADP-37, ADP-38, ADP-118)

Based on the code in `src/` (state of `master`) and the Jira backlog. Code is in English, business terms keep their French name (see the glossary). Planned parts are marked _planned_.

## Bounded contexts

| Context                                   | Code                                                      | Responsibility                                                               | Status  |
| ----------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------- | ------- |
| Identity and access                       | `src/auth.ts`, `src/middlewares/`, `src/modules/account/` | Accounts, sessions, sign-up with role, roles (customer, worker, admin), bans | done    |
| Artisan profile                           | `src/modules/artisans/`, `src/modules/admin/`             | Artisan company profile, completeness, validation by an admin, resubmission  | partial |
| Artisan search                            | `src/modules/artisans/search/`                            | Public read model: search by trade and location, public profile              | done    |
| Intervention request                      | `src/modules/interventions/`, `src/modules/trades/`       | Customer request (draft, sent to several artisans), trades catalogue         | partial |
| Quote _(planned)_                         | -                                                         | Quote created by the artisan, accepted or declined by the customer           | todo    |
| Scheduling _(planned)_                    | table `worker_availabilities`                             | Availabilities, appointments                                                 | todo    |
| Tracking _(planned)_                      | `intervention.status`                                     | Progress of an accepted intervention, completion report                      | todo    |
| Payment, Review, Notification _(planned)_ | -                                                         | Deposit and balance, reviews and rating, in-app and email notifications      | todo    |

### Context map

```
Identity and access --(Open Host: session + role)--> every context
Artisan profile --(Published Language: validation status, complete profile)--> Artisan search
Artisan profile --(Customer/Supplier: approved + complete artisans)--> Intervention request
Intervention request --(accepted request)--> Quote --> Scheduling --> Tracking --> Payment --> Review
Notification <-- domain events from all contexts (planned)
```

Relations as implemented today:

- Every context depends on Identity and access through the `requireAuth` / `requireRole` middlewares (`c.get('session')`): an upstream Open Host Service.
- Intervention request reads the artisan profile through `completeProfile` (`src/modules/artisans/profile-completeness.ts`) and `validationStatus = 'approved'`. Artisan profile is upstream; the same predicate is reused by the admin queue, the search and the recipients list so the rules cannot drift.
- Artisan search is a read model over the profile tables: it only exposes approved and complete profiles, with a public DTO distinct from the artisan's own profile DTO.
- Contexts share one database and reference each other by id only (`worker_profile.id`, `user.id`).

## Aggregates, entities, value objects

### Identity and access

- **User** (aggregate root, Better Auth): `id`, `email`, `name`, `emailVerified`, `role` (`customer | worker | admin`), ban state (`banned`, `banReason`, `banExpires`). Owns `Session` and `Account` (credentials or Google).
- Invariants: only `customer` and `worker` can be chosen at sign-up (`signupRole`); a user cannot change their own role through profile update; a Google sign-up starts with `role = null` until the role is chosen (`PATCH /api/me/role`); `admin` is created by script (`db:seed:admin`).

### Artisan profile

- **ArtisanProfile** (aggregate root, table `worker_profile`, one per user): company (`companyName`, `siret`, `phone`, `description`), address, working area (departure address, coordinates, `serviceRadiusKm`, default 20), `validationStatus` (`pending | approved | rejected`) and `validationReason`.
- Value objects: `Siret` (14 digits, unique), `Address` (street, postal code, city, country), `ServiceArea` (departure address and radius).
- Entities inside the aggregate (tables exist, routes _planned_): `Photo`, `WeeklyAvailability` (day 0-6, start, end), `Document` (type `kbis | identity | insurance | professional_certification | other`, status `pending | verified | rejected`), `Service` with `ServicePrice` (`pricingType` fixed, hourly, daily, per_unit, starting_at, quote; `amount`, `currency`).
- Invariants: a profile is **complete** when company name, phone, address, departure address, a 14-digit SIRET and a radius are filled. Only complete profiles can be approved, listed in the admin decision queue, or shown in search. A rejection carries a reason.
- Validation lifecycle (`validationStatus`): a profile starts `pending` (signing up as a worker creates an empty one, finalizing it with `POST /api/artisans` keeps it `pending`). Two actors change it:
  - the admin decides a complete profile: `approve` gives `approved`, `reject` gives `rejected` with a reason, from any status (a decision can be reversed);
  - the artisan, after a rejection, corrects the profile (`PUT /api/artisans/me`) then asks for a new validation with `POST /api/artisans/me/resubmit`: `rejected -> pending`, the reason is cleared and the profile is back in the admin queue. This is the only transition the artisan can trigger.
- Resubmission invariants: it is an explicit action, never a side effect of an edit, so `PUT /api/artisans/me` never changes the status and an approved artisan who edits their phone number stays approved. Only a rejected, complete profile can be resubmitted (`409` for `pending` and `approved`, `404` without a complete profile). It is a single conditional update, so of two simultaneous calls exactly one succeeds, and it changes nothing but the status and the reason. A resubmitted profile is not approved: it stays out of the search and the recipients of requests until an admin approves it.

### Intervention request

- **Intervention** (aggregate root, table `intervention`): `customerId`, `tradeId`, `title`, `description`, `urgency` (`low | normal | urgent`), address (street, postal code, city, optional latitude and longitude), `status`.
- **InterventionSubmission** (entity, `intervention_submission`): the request sent to one artisan, `status` (`pending | quoted | declined`), unique per (intervention, artisan).
- **Trade** (reference data, inserted by migration `0005`): `slug`, `name`.
- Value objects: `Urgency`, `Address`, `InterventionStatus`.
- Lifecycle (`intervention_status`): `draft -> submitted -> quoted -> accepted -> scheduled -> in_progress -> completed -> paid`, plus `cancelled`. On `master` only `draft -> submitted` is implemented (send to one or more approved, complete artisans, in one transaction). Edit and delete are only allowed on a draft, by the owner. The other transitions belong to the Quote, Scheduling, Tracking and Payment contexts (_planned_).
- Visibility: a customer sees their requests, an artisan the requests sent to them, an admin all of them.

### Search (read model)

`ArtisanSummary` / `ArtisanProfile` DTOs: display name, trades, rates, rating, distance from the searched point (Haversine over stored coordinates, not PostGIS), photos. Filters: trade, free text (accent-insensitive), location, maximum distance from that location (`maxDistanceKm`, needs a location), max hourly rate; sort by relevance, distance, rating (best first, unrated last) or price. Reviews do not exist yet, so ratings are null and the rating sort falls back to the name order.

## Domain events (event storming, ADP-33)

In business order, from the code and the backlog:

`AccountCreated` -> `RoleChosen` -> `ArtisanProfileSubmitted` -> `ArtisanApproved` / `ArtisanRejected` (-> `ArtisanProfileResubmitted` -> `ArtisanApproved` / `ArtisanRejected` again) -> `InterventionDrafted` -> `InterventionSent` -> _QuoteSent_ -> _QuoteAccepted_ / _QuoteDeclined_ -> _AppointmentBooked_ -> _InterventionStarted_ -> _InterventionCompleted_ -> _PaymentReceived_ -> _ReviewPosted_.

Italic events are planned. None is published on a bus yet: state changes are direct database writes.

## Glossary (ubiquitous language)

| Term (FR)                  | Term in code              | Definition                                                              |
| -------------------------- | ------------------------- | ----------------------------------------------------------------------- |
| Client                     | `customer`                | User who requests interventions                                         |
| Artisan / prestataire      | `worker`, `workerProfile` | Craftsperson offering services; the API prefix is `artisans`            |
| Administrateur             | `admin`                   | Validates artisan accounts                                              |
| Métier                     | `trade`                   | Category of craft (plombier, électricien...)                            |
| Demande d'intervention     | `intervention`            | Customer's request for work at an address                               |
| Brouillon                  | `draft`                   | Request not yet sent, editable and deletable                            |
| Envoi                      | `interventionSubmission`  | A request sent to one artisan                                           |
| Urgence                    | `urgency`                 | `low`, `normal`, `urgent`                                               |
| Profil complet             | `completeProfile`         | Profile with all mandatory fields; required to be validated and visible |
| Validation du compte       | `validationStatus`        | `pending`, `approved`, `rejected`, decided by an admin                  |
| Redépôt                    | `resubmit`                | New validation request after a rejection (`rejected -> pending`)        |
| Zone d'intervention        | `serviceRadiusKm`         | Departure address and radius the artisan covers                         |
| Justificatif               | `workerDocuments`         | Legal document (Kbis, ID, insurance, certification)                     |
| Disponibilité              | `workerAvailabilities`    | Recurring weekly slot                                                   |
| Devis _(planned)_          | `quote`                   | Priced offer from an artisan for a request                              |
| Rendez-vous _(planned)_    | `appointment`             | Booked slot for an accepted quote                                       |
| Acompte, solde _(planned)_ | `payment`                 | Deposit and balance                                                     |
| Avis _(planned)_           | `review`                  | Customer rating and comment after completion                            |

The database diagram is [database-schema.svg](database-schema.svg); planned HTTP contracts are in `contracts/planned.json`.
