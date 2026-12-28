// SOMART letterhead banner for printable documents (Print / Save as PDF).
// Matches the generated PDFs (src/lib/pdfChrome.ts → drawBrandBanner): a soft
// lavender full-width band with a curved lower edge; centered logo mark, bold
// navy company name, then location / website / phone lines with navy round icons.

const NAVY = "#16225c";
const MUTED = "#5b6478";
const LAVENDER = "#ebe9fb";

type Props = {
  companyName?: string;
  address?: string;
  phone?: string;
  website?: string;
  logoUrl?: string;
  /** Tailwind classes that cancel the parent's padding so the band runs edge to edge. */
  bleedClassName?: string;
};

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
      style={{ background: NAVY }}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {children}
      </svg>
    </span>
  );
}

export default function BrandBanner({
  companyName,
  address,
  phone,
  website,
  logoUrl,
  bleedClassName = "",
}: Props) {
  const lines: { key: string; text: string; icon: React.ReactNode }[] = [];
  if (address)
    lines.push({
      key: "location",
      text: address,
      icon: (
        <>
          <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
          <circle cx="12" cy="10" r="2.5" />
        </>
      ),
    });
  if (website)
    lines.push({
      key: "website",
      text: website,
      icon: (
        <>
          <circle cx="12" cy="12" r="9.5" />
          <path d="M2.5 12h19M12 2.5c2.7 2.7 4 6 4 9.5s-1.3 6.8-4 9.5c-2.7-2.7-4-6-4-9.5s1.3-6.8 4-9.5Z" />
        </>
      ),
    });
  if (phone)
    lines.push({
      key: "phone",
      text: phone,
      icon: (
        <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.4-1.2a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z" />
      ),
    });

  return (
    <div
      className={`relative ${bleedClassName}`}
      style={{ WebkitPrintColorAdjust: "exact", printColorAdjust: "exact" }}
    >
      <div
        className="flex flex-col items-center px-6 pb-5 pt-8"
        style={{ background: LAVENDER }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={logoUrl || "/logo-mark-navy.png"}
          alt=""
          width={72}
          height={72}
          className="object-contain"
          style={{ background: "transparent" }}
        />
        <p
          className="mt-2 text-4xl font-bold leading-none tracking-tight"
          style={{ color: NAVY }}
        >
          {(companyName || "SOMART").toUpperCase()}
        </p>
        {lines.length > 0 && (
          <div className="mt-4 flex flex-col items-center gap-2">
            {lines.map((l) => (
              <div key={l.key} className="flex items-center gap-2.5">
                <Badge>{l.icon}</Badge>
                <span className="text-lg" style={{ color: MUTED }}>
                  {l.text}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* Curved lower edge, deepest a little right of center. */}
      <svg
        className="block h-7 w-full"
        viewBox="0 0 100 10"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path d="M0 0H100V3.5C78 11 40 10.5 0 2.5Z" fill={LAVENDER} />
      </svg>
    </div>
  );
}
