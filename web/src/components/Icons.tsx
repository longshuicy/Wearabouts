import type { Sky } from "../weather/openMeteo";

type P = { size?: number; className?: string };
const base = (size = 22) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

export const GearIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);

const SparkleIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className} fill="currentColor" stroke="none">
    <path d="M10 4c.9 5 2.5 6.600 7.500 7.500-5 .9-6.600 2.500-7.500 7.500-.9-5-2.500-6.600-7.500-7.500 5-.9 6.600-2.500 7.500-7.500zM19 2.500c.4 2.100 1.100 2.800 3.200 3.200-2.100.4-2.800 1.100-3.200 3.200-.4-2.100-1.100-2.800-3.200-3.200 2.100-.4 2.800-1.100 3.200-3.200z" />
  </svg>
);

/** Small mark after the name of a piece whose picture is the AI-enhanced version, not the basic cut-out. */
export const AiMark = () => (
  <span className="ai-mark" role="img" aria-label="AI-enhanced picture" title="AI-enhanced picture"><SparkleIcon size={12} /></span>
);

export const ExpandIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className}>
    <path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" />
  </svg>
);

export const CalendarIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className}>
    <rect x="3.5" y="5" width="17" height="15" rx="1.5" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);
export const BookIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className}>
    <path d="M12 6c-2-1.5-5-2-8-1.5v14c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-14c-3-.5-6 0-8 1.5zM12 6v14" />
  </svg>
);
export const HangerIcon = ({ size, className }: P) => (
  <svg {...base(size)} className={className}>
    <path d="M10 7a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v1l8.4 5.2c.9.6.5 1.8-.5 1.8H4.1c-1 0-1.4-1.2-.5-1.8L12 11" />
  </svg>
);
export const CloseIcon = ({ size = 20 }: P) => (
  <svg {...base(size)}>
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
export const CheckIcon = ({ size = 18 }: P) => (
  <svg {...base(size)} strokeWidth={2}>
    <path d="M5 12l5 5L20 7" />
  </svg>
);
export const BackIcon = ({ size = 18 }: P) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M15 5l-7 7 7 7" />
  </svg>
);
export const FilterIcon = ({ size = 16 }: P) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M4 6h16M7 12h10M10 18h4" />
  </svg>
);
export const AlertIcon = ({ size = 18 }: P) => (
  <svg {...base(size)} strokeWidth={1.8} className="alert-icon">
    <path d="M12 8v5M12 16.5v.5" />
    <circle cx="12" cy="12" r="9" />
  </svg>
);
export const ShuffleIcon = ({ size = 16 }: P) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M16 4h4v4M4 20L20 4M20 16v4h-4M15 15l5 5M4 4l5 5" />
  </svg>
);
export const PinIcon = ({ size = 14 }: P) => (
  <svg {...base(size)} strokeWidth={1.8}>
    <path d="M12 21s-6-5.3-6-10.5a6 6 0 0 1 12 0C18 15.7 12 21 12 21z" />
    <circle cx="12" cy="10.5" r="2" />
  </svg>
);
export const HeartIcon = ({ size = 22, filled }: P & { filled?: boolean }) => (
  <svg {...base(size)} fill={filled ? "currentColor" : "none"}>
    <path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" />
  </svg>
);

const cloud = "M7 17h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 10.5 3.5 3.5 0 0 0 7 17z";
export function SkyIcon({ sky, size = 20 }: { sky: Sky; size?: number }) {
  return (
    <svg {...base(size)} strokeWidth={1.5}>
      {sky === "clear" && (
        <>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v1.5M12 19.5V21M3 12h1.5M19.5 12H21M5.6 5.6l1 1M17.4 17.4l1 1M5.6 18.4l1-1M17.4 6.6l1-1" />
        </>
      )}
      {sky === "partly" && (
        <>
          <path d="M9 4.5v1M4.5 9h1M5.8 5.8l.7.7M12.2 5.8l-.7.7" />
          <path d="M6.6 11a3 3 0 0 1 5.2-2.6" />
          <path d="M9 19h8a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.3 1.3A2.9 2.9 0 0 0 9 19z" />
        </>
      )}
      {(sky === "cloudy" || sky === "fog") && <path d={cloud} />}
      {sky === "fog" && <path d="M5 20h14M7 22.5h10" />}
      {sky === "rain" && (
        <>
          <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7.5 3.5 3.5 0 0 0 7 14z" />
          <path d="M8 17l-1 3M12 17l-1 3M16 17l-1 3" />
        </>
      )}
      {sky === "snow" && (
        <>
          <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7.5 3.5 3.5 0 0 0 7 14z" />
          <path d="M8 18h.01M12 20h.01M16 18h.01M10 22h.01M14 22h.01" strokeWidth={2.4} />
        </>
      )}
      {sky === "storm" && (
        <>
          <path d="M7 14h10a4 4 0 0 0 .5-7.97A6 6 0 0 0 6.1 7.5 3.5 3.5 0 0 0 7 14z" />
          <path d="M12.5 15l-2 3.5h3l-2 3.5" />
        </>
      )}
    </svg>
  );
}
