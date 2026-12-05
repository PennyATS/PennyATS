CREATE TABLE "hires" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"offer_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"hire_type" text,
	"full_name" text NOT NULL,
	"preferred_name" text,
	"contact_email" text,
	"job_title" text NOT NULL,
	"department" text,
	"location" text,
	"work_arrangement" text,
	"time_zone" text,
	"start_date" date,
	"manager_user_id" uuid,
	"work_email" text,
	"external_ref" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason_code" text,
	"cancel_note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hires_status_check" CHECK ("hires"."status" in ('pending', 'preboarding', 'active', 'completed', 'cancelled', 'no_show')),
	CONSTRAINT "hires_hire_type_check" CHECK ("hires"."hire_type" is null or "hires"."hire_type" in ('full_time', 'part_time', 'contract', 'internship', 'temporary')),
	CONSTRAINT "hires_work_arrangement_check" CHECK ("hires"."work_arrangement" is null or "hires"."work_arrangement" in ('onsite', 'hybrid', 'remote')),
	CONSTRAINT "hires_cancel_reason_check" CHECK ("hires"."cancel_reason_code" is null or "hires"."cancel_reason_code" in ('offer_declined', 'offer_rescinded', 'withdrew', 'no_show', 'other')),
	CONSTRAINT "hires_preboarding_needs_start_check" CHECK ("hires"."status" <> 'preboarding' or "hires"."start_date" is not null)
);
--> statement-breakpoint
CREATE TABLE "onboarding_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hire_id" uuid NOT NULL,
	"task_id" uuid,
	"type" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_user_id" uuid,
	"api_key_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_events_actor_type_check" CHECK ("onboarding_events"."actor_type" in ('user', 'new_hire', 'external', 'api_key', 'agent', 'system'))
);
--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_manager_user_id_users_id_fk" FOREIGN KEY ("manager_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hires" ADD CONSTRAINT "hires_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_hire_id_hires_id_fk" FOREIGN KEY ("hire_id") REFERENCES "public"."hires"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hires_application_idx" ON "hires" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "hires_status_start_idx" ON "hires" USING btree ("status","start_date");--> statement-breakpoint
CREATE INDEX "hires_manager_idx" ON "hires" USING btree ("manager_user_id");--> statement-breakpoint
CREATE INDEX "hires_job_idx" ON "hires" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "onboarding_events_hire_idx" ON "onboarding_events" USING btree ("hire_id","created_at");

--> statement-breakpoint
-- Row-level security for hires and onboarding_events (#268, docs/rls.md, docs/onboarding/architecture.md).
-- A hire follows the job it belongs to (pennyats_can_see_job, so confidential jobs stay confidential),
-- and its manager can also see it. The application layer (lib/hires.ts) still requires
-- onboarding.view (or being the hire's manager) to show a hire.
CREATE OR REPLACE FUNCTION pennyats_hire_job(h uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT job_id FROM hires WHERE id = h
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION pennyats_can_see_hire(h uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT pennyats_is_system() OR coalesce(pennyats_can_see_job(pennyats_hire_job(h)), false) OR EXISTS (
    SELECT 1 FROM hires x WHERE x.id = h AND pennyats_actor() IS NOT NULL AND x.manager_user_id = pennyats_actor()
  )
$$;--> statement-breakpoint
ALTER TABLE "hires" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "hires_system" ON "hires" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
-- The same rule as pennyats_can_see_hire(id), written on the row's own columns so that
-- INSERT ... RETURNING can read the row it just wrote (a STABLE function would not see it).
CREATE POLICY "hires_select" ON "hires" FOR SELECT USING (pennyats_actor() IS NOT NULL AND (pennyats_can_see_job(job_id) OR manager_user_id = pennyats_actor()));
--> statement-breakpoint
-- Creating a hire is part of hiring someone: a person who may manage hires, a recruiter on the job's
-- team, or anyone who may hire the application (the hire_applications flag) may insert.
CREATE POLICY "hires_insert" ON "hires" FOR INSERT WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR pennyats_flag('hire_applications') OR coalesce(pennyats_team_role(job_id) = 'recruiter', false)));
--> statement-breakpoint
CREATE POLICY "hires_update" ON "hires" FOR UPDATE USING (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR coalesce(pennyats_team_role(job_id) = 'recruiter', false))) WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_can_see_job(job_id) AND (pennyats_flag('onboarding_manage') OR coalesce(pennyats_team_role(job_id) = 'recruiter', false)));
--> statement-breakpoint
-- No delete policy: hires go away only with their application, candidate, or job (cascades are not subject to RLS).
ALTER TABLE "onboarding_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "onboarding_events_insert" ON "onboarding_events" FOR INSERT WITH CHECK (pennyats_is_system());
--> statement-breakpoint
-- Readable by whoever can see the hire. Written by server code through the system path after its own permission check. There is no update or delete policy, so the app role cannot change history.
CREATE POLICY "onboarding_events_select" ON "onboarding_events" FOR SELECT USING (pennyats_is_system() OR (pennyats_actor() IS NOT NULL AND pennyats_can_see_hire(hire_id)));
