CREATE TABLE "rediscovery_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"dismissed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rediscovery_dismissals_job_candidate_idx" ON "rediscovery_dismissals" USING btree ("job_id","candidate_id");--> statement-breakpoint
CREATE INDEX "rediscovery_dismissals_candidate_idx" ON "rediscovery_dismissals" USING btree ("candidate_id");--> statement-breakpoint
-- Talent pool rediscovery (#251). Dismissals follow the job's visibility, like stages and applications.
ALTER TABLE "rediscovery_dismissals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "rediscovery_dismissals_job" ON "rediscovery_dismissals" USING (pennyats_can_see_job(job_id)) WITH CHECK (pennyats_can_see_job(job_id));--> statement-breakpoint
-- The text rediscovery searches: resume text plus tags. Wrapped in an IMMUTABLE function (the
-- inputs are plain text, so it is) so it can be indexed; the query must use the same expression.
CREATE OR REPLACE FUNCTION pennyats_candidate_search_text(resume text, tags text[]) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(resume, '') || ' ' || coalesce(array_to_string(tags, ' '), '')
$$;--> statement-breakpoint
CREATE INDEX "candidates_search_fts_idx" ON "candidates" USING gin (to_tsvector('english', pennyats_candidate_search_text(resume_text, tags)));
