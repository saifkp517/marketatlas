import { NextResponse, type NextRequest } from "next/server";

// Guards the whole app with HTTP basic auth. Any user name works; the password is ADMIN_PASSWORD.
// With no ADMIN_PASSWORD set the app refuses every request.
export function proxy(req: NextRequest) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return new NextResponse("ADMIN_PASSWORD is not set.", { status: 503 });
  const header = req.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    try {
      const given = atob(header.slice(6)).split(":").slice(1).join(":");
      if (given.length === password.length && given === password) return NextResponse.next();
    } catch {}
  }
  return new NextResponse("Sign in.", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="MarketAtlas admin", charset="UTF-8"' },
  });
}
