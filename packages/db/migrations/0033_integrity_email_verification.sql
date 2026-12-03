CREATE TABLE "candidate_email_verifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"verified_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "candidate_email_verifications" ADD CONSTRAINT "candidate_email_verifications_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_email_verifications" ADD CONSTRAINT "candidate_email_verifications_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_email_verifications_token_idx" ON "candidate_email_verifications" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "candidate_email_verifications_candidate_idx" ON "candidate_email_verifications" USING btree ("candidate_id","created_at");--> statement-breakpoint
-- Row-level security for email ownership links (#215). Readable with the same visibility as the
-- candidate plus the integrity_view flag. Only system code writes: links are created after the
-- caller's own permission check and confirmed by the public page, which has no signed-in user.
ALTER TABLE "candidate_email_verifications" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "candidate_email_verifications_system" ON "candidate_email_verifications" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "candidate_email_verifications_view" ON "candidate_email_verifications" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
