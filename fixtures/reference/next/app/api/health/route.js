// What only the Next.js fixture has: a route handler, rendered on the server for every request.
export function GET() {
  return Response.json({ ok: true });
}
