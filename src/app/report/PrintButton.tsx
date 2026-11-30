"use client";

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="text-[var(--accent)] hover:underline">
      Print or save as PDF
    </button>
  );
}
