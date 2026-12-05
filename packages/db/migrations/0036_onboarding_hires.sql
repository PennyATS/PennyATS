CREATE TYPE "public"."hire_status" AS ENUM('pending', 'preboarding', 'active', 'completed', 'cancelled', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."hire_type" AS ENUM('full_time', 'part_time', 'contractor', 'intern', 'temporary', 'other');--> statement-breakpoint
CREATE TYPE "public"."work_arrangement" AS ENUM('onsite', 'hybrid', 'remote');--> statement-breakpoint
CREATE TABLE "hires" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"status" "hire_status" DEFAULT 'pending' NOT NULL,
	"start_date" date,
	"manager_id" uuid,
	"hire_type" "hire_type",
	"department" text,
	"location" text,
	"work_arrangement" "work_arrangement",
	"cancelled_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_manager_id_users_id_fk" FOREIGN KEY ("manager_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hires_application_idx" ON "hires" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "hires_job_idx" ON "hires" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE INDEX "hires_candidate_idx" ON "hires" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "hires_manager_idx" ON "hires" USING btree ("manager_id");

--> statement-breakpoint
-- Row-level security for hires (#268, docs/rls.md). A hire follows the job it belongs to
-- (pennyats_can_see_job, so confidential jobs stay confidential) and, on top of that, reading
-- needs the onboarding_view flag (from onboarding.view), the hire_applications flag (anyone who may hire
-- must see the row they just created: INSERT ... RETURNING applies the SELECT policy), or a hiring team
-- role that grants it. The application layer (lib/hires.ts) still requires onboarding.view to show a hire.
-- Creating a hire is part of hiring someone, so anyone who may hire (hire_applications flag, or
-- hiring manager and recruiter on the job's team) or manage hires may insert. Changing a hire
-- needs onboarding_manage or one of those team roles. There is no delete policy: hires go away
-- only with their application, candidate, or job (cascades are not subject to RLS).
ALTER TABLE "hires" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "hires_system" ON "hires" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "hires_select" ON "hires" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_view') OR pennyats_flag('hire_applications') OR coalesce(pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter', 'coordinator'), false)));
--> statement-breakpoint
CREATE POLICY "hires_insert" ON "hires" FOR INSERT WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR pennyats_flag('hire_applications') OR coalesce(pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter'), false)));
--> statement-breakpoint
CREATE POLICY "hires_update" ON "hires" FOR UPDATE USING (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR coalesce(pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter'), false))) WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR coalesce(pennyats_team_role(job_id) IN ('hiring_manager', 'recruiter'), false)));
