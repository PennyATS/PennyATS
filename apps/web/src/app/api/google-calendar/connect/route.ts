import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { getRouteUser, secureCookie } from "@/lib/auth";
import { googleAuthorizationUrl, googleCalendarConfigured } from "@/lib/google-calendar";
import { staffUrl } from "@/lib/origins";

export async function GET() {
  const user = await getRouteUser();
  if (!user) return NextResponse.redirect(new URL(staffUrl("/login")));
  if (!googleCalendarConfigured()) return NextResponse.redirect(new URL(staffUrl("/settings/calendar?status=unconfigured")));
  const state = randomBytes(32).toString("base64url");
  const response = NextResponse.redirect(googleAuthorizationUrl(state));
  response.cookies.set("pennyats_google_oauth_state", state, {
    httpOnly: true, sameSite: "lax", secure: secureCookie,
    path: "/api/google-calendar", maxAge: 600,
  });
  return response;
}
