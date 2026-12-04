// The mark an agent's ENS avatar record points to: its initials (and version) on a two-tone field whose
// hues come from the strategy family's name, so every version of a strategy shares its colours.

import { keccak256, toBytes } from "viem";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** "ai-bull" -> "AB", "fedwatch" -> "F", "momentum-v2" -> "M2". */
export function avatarInitials(label: string): string {
  const version = /-v(\d+)$/.exec(label)?.[1];
  const family = version ? label.slice(0, -`-v${version}`.length) : label;
  const letters = family.split("-").filter(Boolean).map((w) => w[0]!.toUpperCase()).join("").slice(0, 2);
  return `${letters}${version ?? ""}`;
}

export function avatarSvg(label: string): string {
  const family = label.replace(/-v\d+$/, "");
  const h = keccak256(toBytes(family));
  const hue = parseInt(h.slice(2, 6), 16) % 360;
  const hue2 = (hue + 40 + (parseInt(h.slice(6, 8), 16) % 60)) % 360;
  const text = avatarInitials(label);
  const size = text.length > 2 ? 92 : 112;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 256 256" role="img" aria-label="${esc(label)}">`,
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},62%,46%)"/><stop offset="1" stop-color="hsl(${hue2},70%,28%)"/></linearGradient></defs>`,
    `<rect width="256" height="256" fill="url(#g)"/>`,
    `<circle cx="128" cy="128" r="96" fill="none" stroke="#fff" stroke-opacity="0.18" stroke-width="2"/>`,
    `<text x="128" y="128" dy="0.35em" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="-2" fill="#fff">${esc(text)}</text>`,
    "</svg>",
  ].join("");
}
