import { RELEASE_REVALIDATE_SECONDS, resolvePlaygroundRelease } from "@/lib/playground-release";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

export async function GET(request: Request) {
  if (request.body !== null || new URL(request.url).search !== "") {
    return Response.json(
      { error: "This endpoint accepts no body or query parameters." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }
  try {
    const release = await resolvePlaygroundRelease();
    return new Response(release.script, {
      headers: {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
        "x-playground-version": release.version,
        "x-playground-checked-at": release.checkedAt,
        "x-playground-revalidate-seconds": String(RELEASE_REVALIDATE_SECONDS),
      },
    });
  } catch (error) {
    console.error("Unable to load the latest playground release.", error);
    return Response.json(
      { error: "The latest npm release is unavailable. Try again." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
