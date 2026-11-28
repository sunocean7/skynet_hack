"use client";

import { useId } from "react";

export function MascotCharacter({ size = 48 }: { size?: number }) {
  const uid = useId().replace(/:/g, "");
  const bodyGradId = `port-body-${uid}`;
  const antGradId = `port-ant-${uid}`;

  return (
    <svg
      className="skynet-bot-mascot-svg"
      viewBox="0 0 84 74"
      width={size}
      height={Math.round((size * 74) / 84)}
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bodyGradId} x1="42" y1="18" x2="42" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="65%" stopColor="#f1f4f6" />
          <stop offset="100%" stopColor="#dde3e8" />
        </linearGradient>
        <linearGradient id={antGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#9be622" />
          <stop offset="100%" stopColor="#6fb316" />
        </linearGradient>
      </defs>

      {/* Ground shadow */}
      <ellipse cx="42" cy="68" rx="22" ry="3.5" fill="rgba(0, 0, 0, 0.2)" />

      {/* Feet */}
      <rect x="25" y="54" width="11" height="10" rx="5" fill="#d7dee4" />
      <rect x="48" y="54" width="11" height="10" rx="5" fill="#d7dee4" />

      {/* Antennas */}
      <g className="skynet-bot-mascot-antennas">
        <rect
          x="26"
          y="4"
          width="6.5"
          height="20"
          rx="3.25"
          transform="rotate(-20 29 22)"
          fill={`url(#${antGradId})`}
        />
        <rect
          x="51.5"
          y="4"
          width="6.5"
          height="20"
          rx="3.25"
          transform="rotate(20 55 22)"
          fill={`url(#${antGradId})`}
        />
      </g>

      {/* Left waving arm */}
      <g className="skynet-bot-mascot-arm-left">
        <path
          d="M16 40 C10 39 7 35 8 29 C8.7 26.2 12.2 26 13.4 28.6 C14.1 30.2 14.2 33 17 34"
          fill="#eef2f5"
          stroke="#cfd7de"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </g>

      {/* Right arm */}
      <path
        d="M66 39 C72 40 75 43.5 72.5 47.5 C70.8 50.2 67 49 66.5 46"
        fill="#e9eef2"
        stroke="#cfd7de"
        strokeWidth="1.3"
        strokeLinecap="round"
      />

      {/* Rounded body */}
      <rect
        x="16"
        y="19"
        width="52"
        height="39"
        rx="15"
        fill={`url(#${bodyGradId})`}
        stroke="#d0d8df"
        strokeWidth="1.2"
      />

      {/* Side vents */}
      <rect x="61.5" y="33" width="4.5" height="2" rx="1" fill="#4b5563" />
      <rect x="61.5" y="37" width="4.5" height="2" rx="1" fill="#4b5563" />
      <rect x="61.5" y="41" width="4.5" height="2" rx="1" fill="#4b5563" />

      {/* Eyes */}
      <g className="skynet-bot-mascot-eyes">
        <ellipse cx="32.5" cy="36" rx="3.4" ry="5.4" fill="#1e2429" />
        <ellipse cx="48.5" cy="36" rx="3.4" ry="5.4" fill="#1e2429" />
        <circle cx="33.7" cy="33.8" r="1.2" fill="#ffffff" />
        <circle cx="49.7" cy="33.8" r="1.2" fill="#ffffff" />
      </g>

      {/* Smile */}
      <path
        d="M36.5 44.5 Q40.5 48.2 44.5 44.5"
        stroke="#1e2429"
        strokeWidth="2.3"
        strokeLinecap="round"
        fill="none"
      />

      {/* Glowing green LED */}
      <g className="skynet-bot-mascot-led">
        <circle cx="55.5" cy="48" r="4.2" fill="#a3e635" opacity="0.35" />
        <circle cx="55.5" cy="48" r="2.3" fill="#84cc16" />
      </g>
    </svg>
  );
}

export function MascotBadgeIcon({
  size = 28,
  animated = false,
}: {
  size?: number;
  animated?: boolean;
}) {
  return (
    <svg
      className={animated ? "skynet-bot-badge-svg is-animated" : "skynet-bot-badge-svg"}
      viewBox="0 0 40 40"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
    >
      <circle cx="20" cy="20" r="18.2" fill="#ffffff" stroke="#7cc518" strokeWidth="2.2" />
      <g className="skynet-bot-badge-antennas">
        <line
          x1="14.2"
          y1="14"
          x2="11.2"
          y2="7.2"
          stroke="#7cc518"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <line
          x1="25.8"
          y1="14"
          x2="28.8"
          y2="7.2"
          stroke="#7cc518"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
      </g>
      <rect
        x="8.5"
        y="13.5"
        width="23"
        height="16.5"
        rx="6.8"
        fill="#ffffff"
        stroke="#1e2429"
        strokeWidth="2"
      />
      <ellipse cx="15.8" cy="20.6" rx="1.7" ry="2.6" fill="#1e2429" />
      <ellipse cx="24.2" cy="20.6" rx="1.7" ry="2.6" fill="#1e2429" />
      <path
        d="M17.6 25.2 Q20 27.2 22.4 25.2"
        stroke="#1e2429"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <circle className="skynet-bot-badge-led" cx="27.2" cy="26.3" r="1.4" fill="#7cc518" />
    </svg>
  );
}
