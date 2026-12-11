import React from "react";
import Link from "next/link";

export default function NotFound() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-canvas px-4">
      <div className="max-w-md w-full rounded-2xl border border-navy-900/10 bg-white p-8 text-center shadow-sm space-y-5">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-navy-50 text-navy-900 font-bold text-xl">
          404
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-navy-900">Page not found</h1>
          <p className="text-sm text-navy-500">
            The page or record you requested doesn&apos;t exist or may have been moved.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
          <Link
            href="/pmt/dashboard"
            className="inline-flex h-9 items-center rounded-lg bg-navy-900 px-4 text-xs font-semibold text-white hover:bg-navy-800 transition-colors"
          >
            Go to Dashboard
          </Link>
          <Link
            href="/pmt"
            className="inline-flex h-9 items-center rounded-lg border border-navy-900/15 bg-white px-4 text-xs font-semibold text-navy-800 hover:bg-navy-50 transition-colors"
          >
            Projects
          </Link>
          <Link
            href="/my-projects"
            className="inline-flex h-9 items-center rounded-lg border border-navy-900/15 bg-white px-4 text-xs font-semibold text-navy-800 hover:bg-navy-50 transition-colors"
          >
            My Projects
          </Link>
        </div>
      </div>
    </div>
  );
}
