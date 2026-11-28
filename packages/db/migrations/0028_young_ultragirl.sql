CREATE TABLE "candidate_eeo_responses" (
	"candidate_id" uuid PRIMARY KEY NOT NULL,
	"gender" text,
	"race_ethnicity" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "privacy_requests_kind_check" CHECK ("privacy_requests"."kind" in ('access', 'deletion')),
	CONSTRAINT "privacy_requests_status_check" CHECK ("privacy_requests"."status" in ('open', 'completed', 'denied'))
);
--> statement-breakpoint
ALTER TABLE "candidate_eeo_responses" ADD CONSTRAINT "candidate_eeo_responses_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "privacy_requests_status_due_idx" ON "privacy_requests" USING btree ("status","due_at");
--> statement-breakpoint
ALTER TABLE "candidate_eeo_responses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "candidate_eeo_system" ON "candidate_eeo_responses" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
ALTER TABLE "privacy_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "privacy_requests_authorized" ON "privacy_requests" USING (pennyats_is_system() OR (pennyats_actor() IS NOT NULL AND pennyats_flag('privacy_requests'))) WITH CHECK (pennyats_is_system() OR (pennyats_actor() IS NOT NULL AND pennyats_flag('privacy_requests')));
