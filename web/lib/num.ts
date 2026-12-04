export function n(x: string | number | null | undefined): number {
  if (x === null || x === undefined || x === "") return NaN;
  return typeof x === "number" ? x : Number(x);
}

export function ticker(label: string): string {
  return label.toUpperCase();
}
