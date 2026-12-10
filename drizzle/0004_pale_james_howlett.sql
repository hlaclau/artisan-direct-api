ALTER TABLE "worker_profile" ALTER COLUMN "company_name" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "siret" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "phone" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "postal_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "city" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "departure_address" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "departure_postal_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "worker_profile" ALTER COLUMN "departure_city" DROP NOT NULL;
--> statement-breakpoint
CREATE FUNCTION create_worker_profile_on_signup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'worker' THEN
    INSERT INTO "worker_profile" ("id", "user_id") VALUES (gen_random_uuid()::text, NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER user_create_worker_profile AFTER INSERT ON "user"
FOR EACH ROW EXECUTE FUNCTION create_worker_profile_on_signup();
