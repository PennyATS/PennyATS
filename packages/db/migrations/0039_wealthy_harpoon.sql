CREATE TABLE "application_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"question" jsonb NOT NULL,
	"values" text[] DEFAULT '{}' NOT NULL,
	"file_key" text,
	"file_name" text,
	"file_scan_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "application_questions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "application_answers" ADD CONSTRAINT "application_answers_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "application_answers_application_idx" ON "application_answers" USING btree ("application_id");
--> statement-breakpoint
ALTER TABLE application_answers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY application_answers_read ON application_answers FOR SELECT USING (pennyats_can_see_application(application_id));
--> statement-breakpoint
CREATE POLICY application_answers_write ON application_answers FOR ALL USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
