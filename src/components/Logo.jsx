export function LogoMark({ size = 34, tone = 'light', className = '' }) {
  const rect = tone === 'light' ? '#f3efdf' : '#123c35';
  const stroke = tone === 'light' ? '#123c35' : '#f3efdf';
  return (
    <span
      className={`logo-mark ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 36" width={size} height={size} fill="none">
        <rect x="0.75" y="0.75" width="34.5" height="34.5" rx="10.5" fill={rect} />
        <path d="M18 10.4v15.2M10.4 18h15.2" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" />
        <circle cx="28.1" cy="28.1" r="4.1" fill="#e2ad54" stroke={rect} strokeWidth="2" />
      </svg>
    </span>
  );
}

export default function Logo({ tone = 'light', compact = false, size = 34 }) {
  return (
    <span className={`logo logo--${tone}`}>
      <LogoMark size={size} tone={tone} />
      {!compact && (
        <span className="logo-word">
          Medi<em>Cite</em>
        </span>
      )}
    </span>
  );
}
