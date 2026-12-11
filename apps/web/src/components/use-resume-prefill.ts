"use client";

import { useEffect, useRef, useState } from "react";
import {
  mergePrefillValues,
  type PrefillFieldKey,
  type PrefillableFormValues,
} from "@/lib/resume-parser/prefill";
import type { ResumeParseReason, ResumeParseStatus, ResumePrefill } from "@/lib/resume-parser/types";

export type PrefillNotice = {
  kind: "idle" | "loading" | "applied" | "info" | "warning";
  text: string;
  otherUrls: string[];
};

const FIELD_LABELS: Record<PrefillFieldKey, string> = {
  fullName: "Full name",
  email: "Email",
  phone: "Phone",
  linkedinUrl: "LinkedIn URL",
};

const INITIAL_VALUES: PrefillableFormValues = {
  fullName: "",
  email: "",
  phone: "",
  linkedinUrl: "",
};

const IDLE_NOTICE: PrefillNotice = { kind: "idle", text: "", otherUrls: [] };

type ParseApiPayload = {
  status?: Exclude<ResumeParseStatus, "pending">;
  reason?: ResumeParseReason | null;
  message?: string | null;
  prefill?: ResumePrefill;
};

/**
 * Non-blocking resume prefill hook shared by the public apply form and the recruiter
 * add-candidate form (#315). Never overwrites fields the user has typed or edited,
 * keeps every field editable, and never blocks form submission.
 */
export function useResumePrefill(endpoint: string) {
  const [values, setValues] = useState<PrefillableFormValues>(INITIAL_VALUES);
  const [notice, setNotice] = useState<PrefillNotice>(IDLE_NOTICE);
  const valuesRef = useRef<PrefillableFormValues>(INITIAL_VALUES);
  const dirtyRef = useRef<Set<PrefillFieldKey>>(new Set());
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  function updateField(key: PrefillFieldKey, value: string) {
    dirtyRef.current.add(key);
    const next = { ...valuesRef.current, [key]: value };
    valuesRef.current = next;
    setValues(next);
  }

  function cancelPrefill() {
    abortRef.current?.abort();
    abortRef.current = null;
  }

  async function parseFile(file: File | null) {
    cancelPrefill();
    if (!file || file.size === 0) {
      setNotice(IDLE_NOTICE);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setNotice({
      kind: "loading",
      text: "Reading resume to prefill empty fields… You can keep typing or submit now.",
      otherUrls: [],
    });

    try {
      const body = new FormData();
      body.set("resume", file);
      const response = await fetch(endpoint, {
        method: "POST",
        body,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      const data = (await response.json().catch(() => null)) as ParseApiPayload | null;
      if (controller.signal.aborted) return;

      if (!data || !data.status) {
        setNotice({
          kind: "info",
          text: "Couldn't read contact details from this file. You can still fill in the form and submit.",
          otherUrls: [],
        });
        return;
      }

      if (data.status === "parsed" && data.prefill) {
        const merged = mergePrefillValues(valuesRef.current, dirtyRef.current, data.prefill);
        valuesRef.current = merged.next;
        setValues(merged.next);

        const otherUrls = (data.prefill.profileUrls ?? []).filter(
          (url) => url !== data.prefill?.linkedinUrl,
        );
        const foundAny = Boolean(
          data.prefill.fullName || data.prefill.email || data.prefill.phone || data.prefill.linkedinUrl,
        );

        if (merged.applied.length > 0) {
          const labels = merged.applied.map((k) => FIELD_LABELS[k]).join(", ");
          setNotice({
            kind: "applied",
            text: `Prefilled ${labels} from resume. Review and edit any field before submitting.`,
            otherUrls,
          });
        } else if (foundAny) {
          setNotice({
            kind: "info",
            text: "Resume read. Your existing entries were kept as typed.",
            otherUrls,
          });
        } else {
          setNotice({
            kind: "info",
            text: "Resume text extracted, but no contact details were found to prefill.",
            otherUrls,
          });
        }
        return;
      }

      if (data.status === "unparsed") {
        setNotice({
          kind: "info",
          text:
            data.message ??
            "No selectable text was found in this file. You can still submit your resume and enter your details manually.",
          otherUrls: [],
        });
        return;
      }

      setNotice({
        kind: "warning",
        text:
          data.message ??
          "Could not read this resume for prefill. Check the file or enter your details manually.",
        otherUrls: [],
      });
    } catch {
      if (controller.signal.aborted) return;
      setNotice({
        kind: "info",
        text: "Couldn't prefill from this resume right now. You can still fill in your details and submit.",
        otherUrls: [],
      });
    }
  }

  return {
    values,
    notice,
    updateField,
    parseFile,
    cancelPrefill,
  };
}
