import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getRouteUser } from "@/lib/auth";
import { exchangeGoogleCode, saveGoogleConnection } from "@/lib/google-calendar";
import { staffUrl } from "@/lib/origins";

export async function GET(request: NextRequest) {
  const destination = (status: string) => new URL(staffUrl(`/settings/calendar?status=${status}`));
  const user = await getRouteUser();
  if (!user) return NextResponse.redirect(new URL(staffUrl("/login")));
  const expected = request.cookies.get("pennyats_google_oauth_state")?.value;
  const state = request.nextUrl.searchParams.get("state");
  const valid = Boolean(expected && state && expected.length === state.length &&
    timingSafeEqual(Buffer.from(expected!), Buffer.from(state!)));
  const code = request.nextUrl.searchParams.get("code");
  let status = "error";
  if (valid && code && !request.nextUrl.searchParams.get("error")) {
    try {
      const refreshToken = await exchangeGoogleCode(code);
      await saveGoogleConnection(user.id, refreshToken);
      status = "connected";
    } catch { status = "error"; }
  }
  const response = NextResponse.redirect(destination(status));
  response.cookies.delete("pennyats_google_oauth_state");
  return response;
}
