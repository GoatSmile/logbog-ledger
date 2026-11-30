"use client";

/**
 * A hover and focus tooltip for server-rendered charts. Marks carry
 * data-tip="<key>"; the readouts come in as data, so the chart itself stays
 * server-rendered and the tooltip only adds to what the table and legend
 * already show. While a mark is active the others in the same layer fade.
 */
import { useRef, useState } from "react";

export interface TipRow {
  label: string;
  value: string;
  /** CSS colour for the short line key; none for a total row. */
  color?: string;
  strong?: boolean;
}

export interface Tip {
  title: string;
  rows: TipRow[];
  note?: string;
}

const WIDTH = 264;

export function TipLayer({ tips, children, className = "" }: { tips: Record<string, Tip>; children: React.ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const activeEl = useRef<Element | null>(null);
  const [state, setState] = useState<{ key: string; left: number; top: number } | null>(null);

  const activate = (el: Element | null) => {
    if (activeEl.current === el) return;
    activeEl.current?.removeAttribute("data-active");
    el?.setAttribute("data-active", "");
    activeEl.current = el;
  };
  const place = (key: string, x: number, y: number) => {
    const box = ref.current!.getBoundingClientRect();
    const left = x - box.left + 14 + WIDTH > box.width ? x - box.left - 14 - WIDTH : x - box.left + 14;
    setState({ key, left: Math.max(0, left), top: Math.max(0, y - box.top + 10) });
  };
  const hide = () => {
    activate(null);
    setState(null);
  };
  const fromPointer = (e: React.PointerEvent) => {
    const el = (e.target as Element).closest("[data-tip]");
    const key = el?.getAttribute("data-tip");
    if (!el || !key || !tips[key]) return hide();
    activate(el);
    place(key, e.clientX, e.clientY);
  };

  const tip = state ? tips[state.key] : null;
  return (
    <div
      ref={ref}
      className={`tip-layer relative ${className}`}
      onPointerMove={fromPointer}
      onPointerDown={fromPointer}
      onPointerLeave={(e) => e.pointerType === "mouse" && hide()}
      onFocus={(e) => {
        const el = (e.target as Element).closest("[data-tip]");
        const key = el?.getAttribute("data-tip");
        if (!el || !key || !tips[key]) return;
        activate(el);
        const r = el.getBoundingClientRect();
        place(key, r.left + r.width / 2, r.top + r.height / 2);
      }}
      onBlur={hide}
      onKeyDown={(e) => e.key === "Escape" && hide()}
    >
      {children}
      {tip && state && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 rounded border border-[var(--line)] bg-[var(--card)] p-3 text-sm shadow-md"
          style={{ left: state.left, top: state.top, width: WIDTH }}
        >
          <div className="mb-1.5 text-xs text-[var(--muted)]">{tip.title}</div>
          <table className="w-full">
            <tbody>
              {tip.rows.map((r, i) => (
                <tr key={i}>
                  <td className="w-4 py-0.5 align-middle">
                    {r.color && <span className="block h-0.5 w-3 rounded" style={{ background: r.color }} />}
                  </td>
                  <td className={`py-0.5 pr-2 ${r.strong ? "font-medium" : "text-[var(--muted)]"}`}>{r.label}</td>
                  <td className={`whitespace-nowrap py-0.5 text-right tabular-nums ${r.strong ? "font-semibold" : "font-medium"}`}>{r.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {tip.note && <div className="mt-1.5 text-xs text-[var(--muted)]">{tip.note}</div>}
        </div>
      )}
    </div>
  );
}
