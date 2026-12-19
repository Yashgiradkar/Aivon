import { NextResponse } from 'next/server';
import { clerkMiddleware, createRouteMatcher } from '@clerk/nextjs/server'

const isPublicRoute = createRouteMatcher([
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/error(.*)",
  "/api/auth/demo(.*)",
  "/travel(.*)",
]);

const isOrgFreeRoute = createRouteMatcher([
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/org-selection(.*)",
  "/error(.*)",
  "/api/auth/demo(.*)",
  "/travel(.*)",
]);

export default clerkMiddleware(
  async (auth, req) => {
    const { userId, orgId } = await auth();

    if (!isPublicRoute(req)) {
      await auth.protect();
    }

    if (userId && !orgId && !isOrgFreeRoute(req)) {
      const searchParams = new URLSearchParams({
        redirectUrl: req.nextUrl.pathname,
      });

      const orgSelection = new URL(
        `/org-selection?${searchParams.toString()}`,
        req.url,
      );

      return NextResponse.redirect(orgSelection);
    }
  },
  {
    signInUrl: "/sign-in",
    signUpUrl: "/sign-up",
  },
);

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)',
  ],
}
