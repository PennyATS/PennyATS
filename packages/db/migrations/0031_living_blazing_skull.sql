CREATE TABLE "candidate_document_fingerprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integrity_check_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"trigger" text NOT NULL,
	"rule_set" text NOT NULL,
	"status" text NOT NULL,
	"error_code" text,
	"findings_observed" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "integrity_check_runs_trigger_check" CHECK ("integrity_check_runs"."trigger" in ('apply', 'add', 'import', 'manual')),
	CONSTRAINT "integrity_check_runs_status_check" CHECK ("integrity_check_runs"."status" in ('completed', 'partial', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "integrity_finding_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"finding_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value_hash" text NOT NULL,
	"related_candidate_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integrity_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid,
	"severity" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"title" text NOT NULL,
	"explanation" text NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrity_findings_severity_check" CHECK ("integrity_findings"."severity" in ('info', 'needs_review')),
	CONSTRAINT "integrity_findings_status_check" CHECK ("integrity_findings"."status" in ('open', 'reviewed', 'dismissed', 'resolved', 'not_observed'))
);
--> statement-breakpoint
CREATE TABLE "integrity_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"finding_id" uuid NOT NULL,
	"reviewer_id" uuid,
	"action" text NOT NULL,
	"note" text,
	"remember_pair" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integrity_reviews_action_check" CHECK ("integrity_reviews"."action" in ('reviewed', 'dismissed', 'resolved', 'reopened'))
);
--> statement-breakpoint
CREATE TABLE "integrity_submission_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"ip_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidate_document_fingerprints" ADD CONSTRAINT "candidate_document_fingerprints_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_check_runs" ADD CONSTRAINT "integrity_check_runs_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_check_runs" ADD CONSTRAINT "integrity_check_runs_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_finding_evidence" ADD CONSTRAINT "integrity_finding_evidence_finding_id_integrity_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."integrity_findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_finding_evidence" ADD CONSTRAINT "integrity_finding_evidence_related_candidate_id_candidates_id_fk" FOREIGN KEY ("related_candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_findings" ADD CONSTRAINT "integrity_findings_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_findings" ADD CONSTRAINT "integrity_findings_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_reviews" ADD CONSTRAINT "integrity_reviews_finding_id_integrity_findings_id_fk" FOREIGN KEY ("finding_id") REFERENCES "public"."integrity_findings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_reviews" ADD CONSTRAINT "integrity_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_submission_events" ADD CONSTRAINT "integrity_submission_events_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "integrity_submission_events" ADD CONSTRAINT "integrity_submission_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "candidate_document_fingerprints_unique_idx" ON "candidate_document_fingerprints" USING btree ("candidate_id","sha256");--> statement-breakpoint
CREATE INDEX "candidate_document_fingerprints_sha_idx" ON "candidate_document_fingerprints" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "integrity_check_runs_candidate_idx" ON "integrity_check_runs" USING btree ("candidate_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "integrity_finding_evidence_unique_idx" ON "integrity_finding_evidence" USING btree ("finding_id","kind","related_candidate_id");--> statement-breakpoint
CREATE INDEX "integrity_finding_evidence_related_idx" ON "integrity_finding_evidence" USING btree ("related_candidate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integrity_findings_key_idx" ON "integrity_findings" USING btree ("key");--> statement-breakpoint
CREATE INDEX "integrity_findings_candidate_idx" ON "integrity_findings" USING btree ("candidate_id","status");--> statement-breakpoint
CREATE INDEX "integrity_reviews_finding_idx" ON "integrity_reviews" USING btree ("finding_id","created_at");--> statement-breakpoint
CREATE INDEX "integrity_submission_events_created_idx" ON "integrity_submission_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "integrity_submission_events_candidate_idx" ON "integrity_submission_events" USING btree ("candidate_id","created_at");
--> statement-breakpoint
-- Row-level security for candidate integrity (#215). Observations follow the same visibility as
-- the candidate they are about (pennyats_can_see_candidate), and on top of that need the
-- integrity_view flag (set from the integrity.view permission) to be read. Writing runs,
-- findings, evidence, and fingerprints is for system code only: checks run after the person's own
-- action has committed, with no acting user. A reviewer may change a finding's status and add a
-- review under their own name, which needs integrity_review.
CREATE OR REPLACE FUNCTION pennyats_integrity_finding_candidate(f uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT candidate_id FROM integrity_findings WHERE id = f
$$;
--> statement-breakpoint
ALTER TABLE "integrity_check_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrity_check_runs_system" ON "integrity_check_runs" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "integrity_check_runs_view" ON "integrity_check_runs" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
--> statement-breakpoint
ALTER TABLE "integrity_findings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrity_findings_system" ON "integrity_findings" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "integrity_findings_view" ON "integrity_findings" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
--> statement-breakpoint
CREATE POLICY "integrity_findings_review" ON "integrity_findings" FOR UPDATE USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_review') AND pennyats_can_see_candidate(candidate_id)) WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_review') AND pennyats_can_see_candidate(candidate_id));
--> statement-breakpoint
ALTER TABLE "integrity_finding_evidence" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrity_finding_evidence_system" ON "integrity_finding_evidence" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "integrity_finding_evidence_view" ON "integrity_finding_evidence" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(pennyats_integrity_finding_candidate(finding_id)));
--> statement-breakpoint
ALTER TABLE "integrity_reviews" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrity_reviews_system" ON "integrity_reviews" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "integrity_reviews_view" ON "integrity_reviews" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(pennyats_integrity_finding_candidate(finding_id)));
--> statement-breakpoint
CREATE POLICY "integrity_reviews_insert" ON "integrity_reviews" FOR INSERT WITH CHECK (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_review') AND reviewer_id = pennyats_actor() AND pennyats_can_see_candidate(pennyats_integrity_finding_candidate(finding_id)));
--> statement-breakpoint
ALTER TABLE "candidate_document_fingerprints" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "candidate_document_fingerprints_system" ON "candidate_document_fingerprints" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "candidate_document_fingerprints_view" ON "candidate_document_fingerprints" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
--> statement-breakpoint
ALTER TABLE "integrity_submission_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "integrity_submission_events_system" ON "integrity_submission_events" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "integrity_submission_events_view" ON "integrity_submission_events" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_flag('integrity_view') AND pennyats_can_see_candidate(candidate_id));
