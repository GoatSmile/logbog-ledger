/**
 * "What is this page?": one sentence for a reader who arrived with no
 * context. Closed by default, a native <details>, so it opens without
 * JavaScript. Not a heading: the page's own h1 follows it.
 *
 * `title` is accepted for older callers and ignored: every page asks the same
 * question, so a reader learns where to look once.
 */
export function PageIntro({ children, tryHint }: { title?: string; children: React.ReactNode; tryHint?: React.ReactNode }) {
  return (
    <details className="group rounded border border-[var(--line)] bg-[var(--card)] text-sm print:hidden">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2 [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="text-[var(--accent)]">
          ⓘ
        </span>
        <span className="font-medium">What is this page?</span>
        <span aria-hidden className="ml-auto text-xs text-[var(--muted)] group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="max-w-3xl space-y-2 border-t border-[var(--line)] px-4 py-3 leading-relaxed">
        {children}
        {tryHint && (
          <p>
            <span className="font-medium">Try: </span>
            {tryHint}
          </p>
        )}
      </div>
    </details>
  );
}
