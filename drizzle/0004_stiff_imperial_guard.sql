ALTER TABLE "worker_profile" DROP CONSTRAINT "worker_profile_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "worker_profile" ADD CONSTRAINT "worker_profile_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;