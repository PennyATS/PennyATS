-- A substring match must contain every three-character gram of its query.
-- The GIN prefilter can have false positives; the search still checks ILIKE.
CREATE FUNCTION pennyats_search_grams(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(array_agg(DISTINCT substr(lower(value), pos, 3)), ARRAY[]::text[])
  FROM generate_series(1, greatest(length(value) - 2, 0)) AS grams(pos)
$$;
--> statement-breakpoint
CREATE INDEX "activity_search_grams_idx" ON "activity" USING gin (pennyats_search_grams("data"::text));
