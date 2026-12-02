import Link from "next/link";

/** Temporary placeholder for screens landing in later phases. */
export function ComingSoon({ title, note }: { title: string; note: string }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[480px] flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="max-w-md text-muted">{note}</p>
      <Link href="/" className="text-sm font-semibold text-primary">
        ← Back to Home
      </Link>
    </main>
  );
}
