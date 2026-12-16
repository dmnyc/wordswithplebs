/**
 * Prize tiles icons: a star in a rounded square. The filled one (star
 * knocked out) is the nav bar button; the outline one matches the menu's
 * line icons.
 */
const STAR = "M12 6.4l1.53 4.1 4.37.18-3.43 2.72 1.17 4.22L12 15.2l-3.64 2.42 1.17-4.22-3.43-2.72 4.37-.18z";

export function PrizeTileFilledIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fillRule="evenodd"
        fill="currentColor"
        d={`M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5z${STAR}`}
      />
    </svg>
  );
}

export function PrizeTileOutlineIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d={STAR} strokeWidth="1.6" />
    </svg>
  );
}
