-- #379: Server Actions now run as the signed-in user, so the hires insert policy must accept everyone the
-- app lets hire. The hiring_manager team preset grants applications.hire, but the policy only accepted
-- the recruiter team role, so a hiring manager's "Hired" rolled back with an RLS error.
DROP POLICY IF EXISTS "hires_insert" ON "hires";
--> statement-breakpoint
CREATE POLICY "hires_insert" ON "hires" FOR INSERT WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR pennyats_flag('hire_applications') OR coalesce(pennyats_team_role(job_id) IN ('recruiter', 'hiring_manager'), false)));
