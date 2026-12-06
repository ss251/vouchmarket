// Each agent's signature colour: the one its sphere has in the landing scene (public/motion/directed), so an agent
// looks the same on every page. A delisted agent turns red, as it does there.
const KNOWN: Record<string, string> = {
  "ai-bull": "#b7ff50",
  fedwatch: "#4b9eef",
  "momentum-v2": "#ff8038",
  momentum: "#ff5c6c",
};
const OTHERS = ["#b48cff", "#5fd4d0", "#ff7ac8", "#ffd24a"];
export const DELISTED_HUE = "#ff5c6c";

export function agentHue(nameOrLabel: string, delisted = false): string {
  if (delisted) return DELISTED_HUE;
  const label = nameOrLabel.replace(/\.vouchmarket\.eth$/, "");
  if (KNOWN[label]) return KNOWN[label];
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return OTHERS[h % OTHERS.length];
}
