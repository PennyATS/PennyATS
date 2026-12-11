CREATE TABLE "workflow_budgets" (
	"key" text PRIMARY KEY NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"used" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"job_id" uuid,
	"approved_by" uuid,
	"generation" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"definition" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"rule_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"trigger" text NOT NULL,
	"job_id" uuid NOT NULL,
	"application_id" uuid,
	"interview_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"action" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reason" text,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_rules" ADD CONSTRAINT "workflow_rules_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_rules" ADD CONSTRAINT "workflow_rules_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_rule_id_workflow_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."workflow_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD CONSTRAINT "workflow_runs_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow_steps" ADD CONSTRAINT "workflow_steps_run_id_workflow_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."workflow_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_event_rule" ON "workflow_runs" USING btree ("event_id","rule_id");--> statement-breakpoint
CREATE INDEX "workflow_run_history" ON "workflow_runs" USING btree ("rule_id","created_at");--> statement-breakpoint
CREATE INDEX "workflow_run_created" ON "workflow_runs" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_step_position" ON "workflow_steps" USING btree ("run_id","position");--> statement-breakpoint
CREATE INDEX "workflow_step_due" ON "workflow_steps" USING btree ("status","due_at");
--> statement-breakpoint
-- Producer scope lives only inside the transaction of a hiring write.
CREATE FUNCTION pennyats_workflow_job() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('pennyats.workflow_job', true), '')::uuid
$$;
--> statement-breakpoint
ALTER TABLE workflow_rules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_manage ON workflow_rules FOR ALL
 USING (pennyats_flag('workflow_manage') AND (job_id IS NULL OR pennyats_can_see_job(job_id)))
 WITH CHECK (pennyats_flag('workflow_manage') AND (job_id IS NULL OR pennyats_can_see_job(job_id)));
--> statement-breakpoint
CREATE POLICY workflow_match ON workflow_rules FOR SELECT USING (
 pennyats_flag('workflow_worker') OR (enabled AND pennyats_workflow_job() IS NOT NULL
 AND pennyats_can_see_job(pennyats_workflow_job()) AND (job_id IS NULL OR job_id = pennyats_workflow_job())));
--> statement-breakpoint
ALTER TABLE workflow_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_run_read ON workflow_runs FOR SELECT USING (
 pennyats_flag('workflow_worker') OR (pennyats_can_see_job(job_id) AND
 (pennyats_flag('workflow_manage') OR pennyats_flag('privacy_requests') OR job_id = pennyats_workflow_job())));
--> statement-breakpoint
CREATE POLICY workflow_run_insert ON workflow_runs FOR INSERT WITH CHECK (
 job_id = pennyats_workflow_job() AND pennyats_can_see_job(job_id) AND job_id = pennyats_application_job(application_id)
 AND EXISTS (SELECT 1 FROM workflow_rules r WHERE r.id = rule_id AND r.enabled AND r.generation = workflow_runs.generation
 AND (r.job_id = workflow_runs.job_id OR (r.job_id IS NULL AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = workflow_runs.job_id AND NOT j.confidential)))));
--> statement-breakpoint
CREATE POLICY workflow_run_expire ON workflow_runs FOR DELETE USING (pennyats_flag('workflow_worker'));
--> statement-breakpoint
ALTER TABLE workflow_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_step_read ON workflow_steps FOR SELECT USING (
 pennyats_flag('workflow_worker') OR EXISTS (SELECT 1 FROM workflow_runs r WHERE r.id = run_id));
--> statement-breakpoint
CREATE POLICY workflow_step_insert ON workflow_steps FOR INSERT WITH CHECK (
 EXISTS (SELECT 1 FROM workflow_runs r JOIN workflow_rules w ON w.id = r.rule_id WHERE r.id = run_id
 AND r.job_id = pennyats_workflow_job() AND w.generation = r.generation AND status = 'queued' AND attempts = 0
 AND position >= 0 AND workflow_steps.action = (w.definition->'actions'->workflow_steps.position)));
--> statement-breakpoint
CREATE POLICY workflow_step_update ON workflow_steps FOR UPDATE USING (pennyats_flag('workflow_worker'));
--> statement-breakpoint
ALTER TABLE workflow_budgets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY workflow_budget_worker ON workflow_budgets USING (pennyats_flag('workflow_worker'));

--> statement-breakpoint
-- A generation identifies one approval. Any edit invalidates queued work, even after re-enable.
CREATE FUNCTION pennyats_workflow_rule_change() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  actor uuid := public.pennyats_actor();
  kind text := CASE WHEN actor IS NULL THEN 'system' ELSE 'user' END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(NEW.id, OLD.id)::text, 345));
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.audit_log(action, actor_id, actor_type, data) VALUES
      ('workflow_rule_deleted', actor, kind, jsonb_build_object('rule_id', OLD.id));
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.generation := OLD.generation + 1;
    UPDATE public.workflow_steps s SET status = 'cancelled', reason = 'rule_changed'
      FROM public.workflow_runs r WHERE s.run_id = r.id AND r.rule_id = OLD.id AND s.status IN ('queued','retrying','delivering');
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.approved_by IS NOT NULL AND NEW.approved_by IS NULL THEN
    NEW.enabled := false;
    NEW.approved_by := NULL;
  ELSE
    NEW.approved_by := actor;
  END IF;
  IF NEW.enabled AND NEW.approved_by IS NULL THEN RAISE EXCEPTION 'Rule activation needs an approving user'; END IF;
  INSERT INTO public.audit_log(action, actor_id, actor_type, data) VALUES
    ('workflow_rule_changed', actor, kind, jsonb_build_object('rule_id', NEW.id, 'generation', NEW.generation, 'enabled', NEW.enabled));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER workflow_rule_change BEFORE INSERT OR UPDATE OR DELETE ON workflow_rules
 FOR EACH ROW EXECUTE FUNCTION pennyats_workflow_rule_change();
