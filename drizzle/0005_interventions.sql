CREATE TYPE "public"."intervention_status" AS ENUM('draft', 'submitted', 'quoted', 'accepted', 'scheduled', 'in_progress', 'completed', 'paid', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."intervention_urgency" AS ENUM('low', 'normal', 'urgent');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('pending', 'quoted', 'declined');--> statement-breakpoint
CREATE TABLE "intervention" (
	"id" text PRIMARY KEY NOT NULL,
	"customer_id" text NOT NULL,
	"trade_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"urgency" "intervention_urgency" DEFAULT 'normal' NOT NULL,
	"street" text NOT NULL,
	"postal_code" varchar(5) NOT NULL,
	"city" text NOT NULL,
	"latitude" numeric(10, 7),
	"longitude" numeric(10, 7),
	"status" "intervention_status" DEFAULT 'draft' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "intervention_submission" (
	"id" text PRIMARY KEY NOT NULL,
	"intervention_id" text NOT NULL,
	"worker_id" text NOT NULL,
	"status" "submission_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "intervention_submission_intervention_worker_unique" UNIQUE("intervention_id","worker_id")
);
--> statement-breakpoint
CREATE TABLE "trade" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "trade_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "intervention" ADD CONSTRAINT "intervention_customer_id_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intervention" ADD CONSTRAINT "intervention_trade_id_trade_id_fk" FOREIGN KEY ("trade_id") REFERENCES "public"."trade"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intervention_submission" ADD CONSTRAINT "intervention_submission_intervention_id_intervention_id_fk" FOREIGN KEY ("intervention_id") REFERENCES "public"."intervention"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "intervention_submission" ADD CONSTRAINT "intervention_submission_worker_id_worker_profile_id_fk" FOREIGN KEY ("worker_id") REFERENCES "public"."worker_profile"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "intervention_customerId_idx" ON "intervention" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "intervention_status_idx" ON "intervention" USING btree ("status");--> statement-breakpoint
CREATE INDEX "intervention_submission_workerId_idx" ON "intervention_submission" USING btree ("worker_id");
--> statement-breakpoint
INSERT INTO "trade" ("id", "slug", "name") VALUES
  (gen_random_uuid()::text, 'plumber', 'Plombier'),
  (gen_random_uuid()::text, 'electrician', 'Électricien'),
  (gen_random_uuid()::text, 'locksmith', 'Serrurier'),
  (gen_random_uuid()::text, 'painter', 'Peintre'),
  (gen_random_uuid()::text, 'carpenter', 'Menuisier'),
  (gen_random_uuid()::text, 'heating', 'Chauffagiste'),
  (gen_random_uuid()::text, 'mason', 'Maçon'),
  (gen_random_uuid()::text, 'roofer', 'Couvreur');
