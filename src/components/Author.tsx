/** Who made Logbog and how to reach him: one place for the footer, /demo and /about. */
export const AUTHOR = {
  name: "Nazar Taras",
  company: "Valent",
  email: "nazar@valent.dk",
  phone: "+45 50 36 71 11",
  phoneHref: "tel:+4550367111",
  site: "valent.dk",
  siteHref: "https://valent.dk",
  cvr: "46546628",
} as const;

const link = "text-[var(--accent)] underline-offset-2 hover:underline";

/** Email, phone and website as real links, one per row. */
export function ContactList() {
  const rows: [string, string, string][] = [
    ["Email", AUTHOR.email, `mailto:${AUTHOR.email}`],
    ["Phone", AUTHOR.phone, AUTHOR.phoneHref],
    ["Website", AUTHOR.site, AUTHOR.siteHref],
  ];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      {rows.map(([label, text, href]) => (
        <div key={label} className="contents">
          <dt className="text-[var(--muted)]">{label}</dt>
          <dd className="min-w-0 break-words">
            <a href={href} className={link} {...(href.startsWith("https:") ? { rel: "noopener" } : {})}>
              {text}
            </a>
          </dd>
        </div>
      ))}
    </dl>
  );
}
