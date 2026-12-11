-- array_to_string(anyarray, text) is STABLE for generic element types. For text[]
-- its result is immutable, so this wrapper is safe in a generated column.
CREATE FUNCTION pennyats_search_tags(tags text[]) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string(tags, ' ') $$;
--> statement-breakpoint
ALTER TABLE "application_notes" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', "body"), 'C')) STORED;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce("rejection_reason", '')), 'C')) STORED;--> statement-breakpoint
ALTER TABLE "candidates" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (
      setweight(to_tsvector('simple', coalesce("full_name", '')), 'A') ||
      setweight(to_tsvector('simple', coalesce(pennyats_search_tags("tags"), '')), 'A') ||
      setweight(to_tsvector('simple', coalesce("resume_text", '')), 'B')) STORED;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', "body"), 'C')) STORED;--> statement-breakpoint
CREATE INDEX "application_notes_search_vector_idx" ON "application_notes" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "applications_search_vector_idx" ON "applications" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "candidates_search_vector_idx" ON "candidates" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "notes_search_vector_idx" ON "notes" USING gin ("search_vector");