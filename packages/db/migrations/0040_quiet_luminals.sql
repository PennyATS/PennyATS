ALTER TABLE "candidates" ADD COLUMN "resume_parse_status" text;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "resume_parse_error" text;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "resume_parsed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_resume_parse_status_check" CHECK ("candidates"."resume_parse_status" is null or "candidates"."resume_parse_status" in ('pending', 'parsed', 'unparsed', 'failed', 'skipped'));