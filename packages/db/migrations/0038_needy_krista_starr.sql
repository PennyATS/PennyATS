CREATE TABLE "candidate_aliases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"candidate_id" uuid NOT NULL,
	"merged_by" uuid,
	"merged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resume_key" text,
	"resume_name" text
);
--> statement-breakpoint
ALTER TABLE "candidate_aliases" ADD CONSTRAINT "candidate_aliases_candidate_id_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "candidate_aliases" ADD CONSTRAINT "candidate_aliases_merged_by_users_id_fk" FOREIGN KEY ("merged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_aliases_candidate_idx" ON "candidate_aliases" USING btree ("candidate_id");--> statement-breakpoint
-- Row-level security for merged candidate aliases (#311): readable with the same visibility as the
-- surviving candidate; only system code (the merge, after its own permission check) writes them.
ALTER TABLE "candidate_aliases" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "candidate_aliases_system" ON "candidate_aliases" USING (pennyats_is_system()) WITH CHECK (pennyats_is_system());
--> statement-breakpoint
CREATE POLICY "candidate_aliases_view" ON "candidate_aliases" FOR SELECT USING (pennyats_actor() IS NOT NULL AND pennyats_can_see_candidate(candidate_id));
