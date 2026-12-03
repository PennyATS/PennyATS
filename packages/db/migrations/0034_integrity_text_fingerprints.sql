CREATE TABLE "candidate_text_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "candidate_text_fingerprints_kind_check" CHECK ("candidate_text_fingerprints"."kind" in ('text', 'band', 'passage'))
);
--> statement-breakpoint
ALTER TABLE "candidate_text_fingerprints" ADD CONSTRAINT "candidate_text_fingerprints_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_text_fingerprints_unique_idx" ON "candidate_text_fingerprints" USING btree ("candidate_id","kind","value");--> statement-breakpoint
CREATE INDEX "candidate_text_fingerprints_lookup_idx" ON "candidate_text_fingerprints" USING btree ("kind","value");
--> statement-breakpoint
-- Row-level security for resume text fingerprints (#217): readable with the same visibility as the
-- candidate plus integrity_view; only system code (the integrity check) writes them.
ALTER TABLE "candidate_text_fingerprints" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "candidate_text_fingerprints_system" ON "candidate_text_fingerprints" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "candidate_text_fingerprints_view" ON "candidate_text_fingerprints" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
