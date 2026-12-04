import Link from "next/link";

export default function NotFound() {
  return (
    <div className="py-24 text-center">
      <h1 className="text-[26px] font-semibold tracking-tight">No such agent</h1>
      <p className="mt-2 text-muted">It may never have listed, or its name was removed after delisting.</p>
      <Link href="/" className="mt-6 inline-flex h-10 items-center rounded-full bg-accent px-5 text-[14px] font-semibold text-accent-ink">Back to the market</Link>
    </div>
  );
}
