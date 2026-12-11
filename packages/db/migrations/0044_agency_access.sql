CREATE TABLE "agencies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agency_job_assignments" (
	"agency_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	CONSTRAINT "agency_job_assignments_agency_id_job_id_pk" PRIMARY KEY("agency_id","job_id")
);
--> statement-breakpoint
CREATE TABLE "agency_recruiters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"email" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agency_job_assignments" ADD CONSTRAINT "agency_job_assignments_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_job_assignments" ADD CONSTRAINT "agency_job_assignments_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD CONSTRAINT "agency_recruiters_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_job_assignments_job_idx" ON "agency_job_assignments" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agency_recruiters_email_idx" ON "agency_recruiters" USING btree (lower(btrim("email")));--> statement-breakpoint
CREATE INDEX "agency_recruiters_agency_idx" ON "agency_recruiters" USING btree ("agency_id");

--> statement-breakpoint
ALTER TABLE public.agencies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_recruiters ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_job_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agencies_system ON public.agencies
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
CREATE POLICY agency_recruiters_system ON public.agency_recruiters
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
CREATE POLICY agency_assignments_system ON public.agency_job_assignments
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
-- Bypass employee job policies only inside this fixed, read-only projection.
-- Never populate the employee actor slot for an external principal.
CREATE FUNCTION public.pennyats_agency_jobs() RETURNS TABLE(id uuid, title text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT j.id, j.title
  FROM public.agency_recruiters r
  JOIN public.agencies a ON a.id = r.agency_id AND a.active
  JOIN public.agency_job_assignments g ON g.agency_id = a.id
  JOIN public.jobs j ON j.id = g.job_id
  WHERE r.id = nullif(current_setting('pennyats.agency_recruiter_id', true), '')::uuid
    AND r.active AND public.pennyats_actor() IS NULL
    AND current_setting('pennyats.flags', true) = 'agency_recruiter'
  ORDER BY j.title, j.id
$$;
--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_name_nonblank" CHECK (btrim("name") <> '');--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD CONSTRAINT "agency_recruiters_email_nonblank" CHECK (btrim("email") <> '');--> statement-breakpoint
-- db:app-role grants execute to the configured application role after migrations.
REVOKE ALL ON FUNCTION public.pennyats_agency_jobs() FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pennyats_app') THEN
    GRANT EXECUTE ON FUNCTION public.pennyats_agency_jobs() TO pennyats_app;
  END IF;
END $$;
