CREATE TABLE "agency_api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recruiter_id" uuid NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_api_keys_prefix_unique" UNIQUE("prefix")
);
--> statement-breakpoint
CREATE TABLE "agency_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"recruiter_id" uuid,
	"email" text NOT NULL,
	"name" text,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"invited_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_invites_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "agency_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"recruiter_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "fee_basis" text;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "fee_rate" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "fee_currency" text;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "fee_effective_date" date;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "fee_terms" text;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_job_assignments" ADD COLUMN "assigned_by" uuid;--> statement-breakpoint
ALTER TABLE "agency_job_assignments" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_recruiters" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_api_keys" ADD CONSTRAINT "agency_api_keys_recruiter_id_agency_recruiters_id_fk" FOREIGN KEY ("recruiter_id") REFERENCES "public"."agency_recruiters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_api_keys" ADD CONSTRAINT "agency_api_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_invites" ADD CONSTRAINT "agency_invites_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_invites" ADD CONSTRAINT "agency_invites_recruiter_id_agency_recruiters_id_fk" FOREIGN KEY ("recruiter_id") REFERENCES "public"."agency_recruiters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_invites" ADD CONSTRAINT "agency_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_sessions" ADD CONSTRAINT "agency_sessions_recruiter_id_agency_recruiters_id_fk" FOREIGN KEY ("recruiter_id") REFERENCES "public"."agency_recruiters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_api_keys_recruiter_idx" ON "agency_api_keys" USING btree ("recruiter_id");--> statement-breakpoint
CREATE INDEX "agency_invites_agency_idx" ON "agency_invites" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "agency_invites_email_idx" ON "agency_invites" USING btree (lower(btrim("email")));--> statement-breakpoint
CREATE INDEX "agency_sessions_recruiter_idx" ON "agency_sessions" USING btree ("recruiter_id");--> statement-breakpoint
ALTER TABLE "agency_job_assignments" ADD CONSTRAINT "agency_job_assignments_assigned_by_users_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;

--> statement-breakpoint
ALTER TABLE public.agency_invites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_api_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agency_invites_system ON public.agency_invites
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
CREATE POLICY agency_sessions_system ON public.agency_sessions
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
CREATE POLICY agency_api_keys_system ON public.agency_api_keys
  USING (public.pennyats_is_system()) WITH CHECK (public.pennyats_is_system());
--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_fee_terms_valid" CHECK (
  ("fee_basis" IS NULL AND "fee_rate" IS NULL AND "fee_currency" IS NULL)
  OR ("fee_basis" = 'percentage' AND "fee_rate" > 0 AND "fee_rate" <= 100 AND "fee_currency" IS NULL)
  OR ("fee_basis" = 'flat' AND "fee_rate" > 0 AND "fee_currency" ~ '^[A-Z]{3}$')
);--> statement-breakpoint
ALTER TABLE "agency_invites" ADD CONSTRAINT "agency_invites_email_nonblank" CHECK (btrim("email") <> '');--> statement-breakpoint
ALTER TABLE "agency_api_keys" ADD CONSTRAINT "agency_api_keys_name_nonblank" CHECK (btrim("name") <> '');
