export function EchoMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="28" height="28" rx="8" fill="var(--pc-accent)" />
      <path
        d="M10.1 7.8h5.5a2.6 2.6 0 0 1 2.6 2.6v3.8a2.6 2.6 0 0 1-2.6 2.6h-3.5l-2.6 2.4v-2.4h-.2a2.1 2.1 0 0 1-1.9-2.1v-4.3a2.6 2.6 0 0 1 2.7-2.6Z"
        fill="none"
        stroke="var(--pc-accent-text)"
        strokeWidth="2.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M21.4 9.7a4.2 4.2 0 0 1 0 5.2"
        fill="none"
        stroke="var(--pc-accent-text)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M24.1 7.9a6.8 6.8 0 0 1 0 8.8"
        fill="none"
        stroke="var(--pc-accent-text)"
        strokeWidth="1.85"
        strokeLinecap="round"
        opacity="0.72"
      />
      <rect
        x="7.5"
        y="23.4"
        width="11.5"
        height="2.4"
        rx="1.2"
        fill="var(--pc-accent-text)"
        opacity="0.78"
      />
      <circle cx="22.5" cy="24.6" r="1.55" fill="var(--pc-accent-text)" />
    </svg>
  );
}

export default function Brand({
  compact = false,
  href,
}: {
  compact?: boolean;
  href?: string;
}) {
  const content = (
    <div className="inline-flex items-center gap-2.5 select-none">
      <EchoMark size={28} />
      {!compact && (
        <div className="leading-tight text-left">
          <div className="text-sm font-semibold tracking-tight text-[var(--pc-text)]">
            PocketContext
          </div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--pc-accent)]">
            Echo
          </div>
        </div>
      )}
    </div>
  );

  if (href) {
    return (
      <a
        href={href}
        className="inline-flex items-center rounded-lg hover:opacity-85 transition-opacity no-underline focus-visible:outline-2 focus-visible:outline-[var(--pc-accent)] focus-visible:outline-offset-2"
      >
        {content}
      </a>
    );
  }
  return content;
}
