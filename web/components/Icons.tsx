type P = { className?: string };
const base = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

export const IconUp = ({ className }: P) => (<svg {...base} className={className}><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" /></svg>);
export const IconDown = ({ className }: P) => (<svg {...base} className={className}><path d="M8 3v10M3.5 8.5 8 13l4.5-4.5" /></svg>);
export const IconShield = ({ className }: P) => (<svg {...base} className={className}><path d="M8 1.75 2.75 3.6v4.1c0 3.1 2.2 5.4 5.25 6.55 3.05-1.15 5.25-3.45 5.25-6.55V3.6L8 1.75Z" /><path d="m6 6 4 4M10 6l-4 4" /></svg>);
export const IconShieldOk = ({ className }: P) => (<svg {...base} className={className}><path d="M8 1.75 2.75 3.6v4.1c0 3.1 2.2 5.4 5.25 6.55 3.05-1.15 5.25-3.45 5.25-6.55V3.6L8 1.75Z" /><path d="m5.6 8.1 1.7 1.7 3.2-3.4" /></svg>);
export const IconClock = ({ className }: P) => (<svg {...base} className={className}><circle cx="8" cy="8" r="6" /><path d="M8 4.75V8l2.25 1.5" /></svg>);
export const IconCheck = ({ className }: P) => (<svg {...base} className={className}><path d="m3.5 8.5 3 3 6-7" /></svg>);
export const IconX = ({ className }: P) => (<svg {...base} className={className}><path d="m4 4 8 8M12 4l-8 8" /></svg>);
export const IconExt = ({ className }: P) => (<svg {...base} className={className}><path d="M6 3.5H3.5v9h9V10M9 3h4v4M13 3 7.5 8.5" /></svg>);
export const IconGavel = ({ className }: P) => (<svg {...base} className={className}><path d="m9.5 2.5 4 4M7.5 4.5l4 4M8.5 3.5l-3 3 4 4 3-3M7.5 8.5 2.5 13.5" /></svg>);
export const IconPayout = ({ className }: P) => (<svg {...base} className={className}><rect x="2" y="4" width="12" height="8" rx="1.5" /><circle cx="8" cy="8" r="1.75" /></svg>);
export const IconHalt = ({ className }: P) => (<svg {...base} className={className}><circle cx="8" cy="8" r="6" /><path d="M6.5 5.75v4.5M9.5 5.75v4.5" /></svg>);
