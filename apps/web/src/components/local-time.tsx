"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";

const TimeZoneContext = createContext<string | null>(null);
export function usePreferredTimeZone(): string | null { return useContext(TimeZoneContext); }
export function TimeZoneProvider({ timeZone, children }: { timeZone: string | null; children: React.ReactNode }) {
  return <TimeZoneContext.Provider value={timeZone}>{children}</TimeZoneContext.Provider>;
}

/**
 * Shows a moment in the viewer's own timezone. The server doesn't know it, so the text is
 * filled in after the page loads (a plain date in UTC until then).
 */
export function LocalTime({ iso, withTime = true }: { iso: string; withTime?: boolean }) {
  const timeZone = useContext(TimeZoneContext);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const d = new Date(iso);
    setText(
      withTime
        ? d.toLocaleString(undefined, { timeZone: timeZone ?? undefined, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
        : d.toLocaleDateString(undefined, { timeZone: timeZone ?? undefined, month: "short", day: "numeric", year: "numeric" }),
    );
  }, [iso, withTime, timeZone]);
  return <time dateTime={iso}>{text ?? iso.slice(0, 10)}</time>;
}

/**
 * A date-and-time input that sends the browser's UTC offset alongside it, so the server can
 * store the exact moment the user meant (see parseScheduledAt). Pre-filled in local time.
 */
export function ScheduleInput({ id, value }: { id: string; value: string | null }) {
  const timeZone = useContext(TimeZoneContext);
  const input = useRef<HTMLInputElement>(null);
  const offset = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (offset.current) offset.current.value = String(new Date().getTimezoneOffset());
    if (input.current && value) {
      const d = new Date(value);
      const pad = (n: number) => String(n).padStart(2, "0");
      input.current.value = timeZone
        ? new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).replace(" ", "T")
        : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
  }, [value, timeZone]);
  return (
    <>
      <input ref={input} id={id} type="datetime-local" name="scheduledAt" className="input w-auto" />
      <input ref={offset} type="hidden" name="tzOffset" defaultValue="0" />
      {timeZone && <input type="hidden" name="timeZone" value={timeZone} />}
    </>
  );
}
