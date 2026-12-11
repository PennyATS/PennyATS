"use client";

import { useState } from "react";
import { rankingPlan, type CandidateSearchSort } from "@/lib/candidate-ranking";

/** Keep the sort default in sync as a user starts or clears a search. */
export function CandidateSearchControls({ query, sort, explicitSort }: {
  query: string;
  sort: CandidateSearchSort;
  explicitSort: boolean;
}) {
  const [text, setText] = useState(query);
  const [selected, setSelected] = useState(sort);
  const [picked, setPicked] = useState(explicitSort);
  return <>
    <label htmlFor="q" className="sr-only">Search</label>
    <input
      id="q"
      name="q"
      value={text}
      onChange={(event) => {
        const next = event.target.value;
        if (!picked) setSelected(rankingPlan(next).sort);
        setText(next);
      }}
      placeholder='Search resumes, notes, and activity: python AND (django OR flask) -intern "machine learning"'
      className="input min-w-0 flex-1"
    />
    <label htmlFor="sort" className="sr-only">Sort by</label>
    <select id="sort" name={picked ? "sort" : undefined} value={selected} onChange={(event) => {
      setPicked(true);
      setSelected(event.target.value as CandidateSearchSort);
    }} className="input w-auto">
      <option value="relevance">Relevance</option>
      <option value="newest">Newest</option>
    </select>
  </>;
}
