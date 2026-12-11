CREATE TABLE "rediscovery_dismissals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"dismissed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rediscovery_dismissals" ADD CONSTRAINT "rediscovery_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rediscovery_dismissals_job_candidate_idx" ON "rediscovery_dismissals" USING btree ("job_id","candidate_id");--> statement-breakpoint
CREATE INDEX "rediscovery_dismissals_candidate_idx" ON "rediscovery_dismissals" USING btree ("candidate_id");--> statement-breakpoint
CREATE POLICY "rediscovery_dismissals_select" ON "rediscovery_dismissals" AS PERMISSIVE FOR SELECT TO public USING (pennyats_can_see_job(job_id) AND pennyats_can_see_candidate(candidate_id));--> statement-breakpoint
CREATE POLICY "rediscovery_dismissals_insert" ON "rediscovery_dismissals" AS PERMISSIVE FOR INSERT TO public WITH CHECK (
  pennyats_can_see_job(job_id) AND pennyats_can_see_candidate(candidate_id)
  AND (
    pennyats_is_system()
    OR pennyats_flag('move_applications')
    OR pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter', 'coordinator')
  )
 AND (pennyats_is_system() OR dismissed_by = pennyats_actor()));--> statement-breakpoint
CREATE POLICY "rediscovery_dismissals_delete" ON "rediscovery_dismissals" AS PERMISSIVE FOR DELETE TO public USING (
  pennyats_can_see_job(job_id) AND pennyats_can_see_candidate(candidate_id)
  AND (
    pennyats_is_system()
    OR pennyats_flag('move_applications')
    OR pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter', 'coordinator')
  )
);--> statement-breakpoint
-- Ordinary application RLS hides hires on confidential or otherwise inaccessible jobs.
-- Rediscovery must still suppress those candidates without revealing the hidden job.
CREATE OR REPLACE FUNCTION public.pennyats_rediscovery_is_unhired(candidate uuid, target_job uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT (
    session_user = current_user
    OR public.pennyats_is_system()
    OR (
      EXISTS (SELECT 1 FROM public.jobs j WHERE j.id = target_job)
      AND public.pennyats_can_see_job(target_job)
      AND EXISTS (
        SELECT 1 FROM public.applications pa
        WHERE pa.candidate_id = candidate
          AND pa.job_id <> target_job
          AND public.pennyats_can_see_job(pa.job_id)
      )
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.applications h
    WHERE h.candidate_id = candidate AND h.status = 'hired'
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.hires hr
    WHERE hr.candidate_id = candidate
  )
$$;
