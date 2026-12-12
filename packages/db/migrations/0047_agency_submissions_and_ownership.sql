CREATE TABLE "agency_candidate_ownership" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"candidate_id" uuid NOT NULL,
	"normalized_email" text NOT NULL,
	"agency_id" uuid NOT NULL,
	"recruiter_id" uuid,
	"origin_job_id" uuid,
	"origin_application_id" uuid,
	"ownership_days" integer NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agency_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"recruiter_id" uuid,
	"job_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"ownership_window_id" uuid,
	"submitted_name" text NOT NULL,
	"submitted_email" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_submissions_application_id_unique" UNIQUE("application_id")
);
--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_candidate_ownership_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_candidate_ownership_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_candidate_ownership_recruiter_id_agency_recruiters_id_fk" FOREIGN KEY ("recruiter_id") REFERENCES "public"."agency_recruiters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_candidate_ownership_origin_job_id_jobs_id_fk" FOREIGN KEY ("origin_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_candidate_ownership_origin_application_id_applications_id_fk" FOREIGN KEY ("origin_application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_recruiter_id_agency_recruiters_id_fk" FOREIGN KEY ("recruiter_id") REFERENCES "public"."agency_recruiters"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_ownership_window_id_agency_candidate_ownership_id_fk" FOREIGN KEY ("ownership_window_id") REFERENCES "public"."agency_candidate_ownership"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_ownership_candidate_expires_idx" ON "agency_candidate_ownership" USING btree ("candidate_id","expires_at");--> statement-breakpoint
CREATE INDEX "agency_ownership_email_expires_idx" ON "agency_candidate_ownership" USING btree (lower(btrim("normalized_email")),"expires_at");--> statement-breakpoint
CREATE INDEX "agency_ownership_agency_idx" ON "agency_candidate_ownership" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "agency_submissions_agency_job_idx" ON "agency_submissions" USING btree ("agency_id","job_id","accepted_at");--> statement-breakpoint
CREATE INDEX "agency_submissions_candidate_idx" ON "agency_submissions" USING btree ("candidate_id");--> statement-breakpoint
CREATE INDEX "agency_submissions_recruiter_idx" ON "agency_submissions" USING btree ("recruiter_id");
--> statement-breakpoint
ALTER TABLE public.agency_candidate_ownership ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_submissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_ownership_system ON public.agency_candidate_ownership
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
CREATE POLICY agency_submissions_system ON public.agency_submissions
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_ownership_email_nonblank" CHECK (btrim("normalized_email") <> '');--> statement-breakpoint
ALTER TABLE "agency_candidate_ownership" ADD CONSTRAINT "agency_ownership_window_valid" CHECK ("expires_at" > "starts_at" AND "ownership_days" > 0);--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_name_nonblank" CHECK (btrim("submitted_name") <> '');--> statement-breakpoint
ALTER TABLE "agency_submissions" ADD CONSTRAINT "agency_submissions_email_nonblank" CHECK (btrim("submitted_email") <> '');--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "candidates_email_lower_idx" ON "candidates" USING btree (lower(btrim("email")));
