/** Avatar circle with initials (Stitch: A, M, R, K in indigo/grey/pink tones). */
const TONES = [
  "bg-primary text-primary-foreground",
  "bg-[#e2dfff] text-[#4b47c9] dark:bg-[#2a2a3d] dark:text-[#9a98f5]",
  "bg-[#ffe9e5] text-[#b93a26] dark:bg-[#3d2320] dark:text-[#ff8a75]",
  "bg-[#d9f2e5] text-[#1a7f54] dark:bg-[#123527] dark:text-[#4fd1a0]",
  "bg-[#fef3c7] text-[#8f5a00] dark:bg-[#2e2718] dark:text-[#f2b84b]",
];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? (parts[1]?.[0] ?? "") : "";
  return (first + second).toUpperCase();
}

export function Avatar({
  name,
  tone = 0,
  size = "md",
}: {
  name: string;
  tone?: number;
  size?: "sm" | "md" | "lg";
}) {
  const sizeClass =
    size === "sm" ? "size-7 text-[11px]" : size === "lg" ? "size-12 text-base" : "size-9 text-xs";
  return (
    <span
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${TONES[tone % TONES.length]} ${sizeClass}`}
    >
      {initials(name)}
    </span>
  );
}
