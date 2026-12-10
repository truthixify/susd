export function amount(value: string | bigint) {
  const n = BigInt(value),
    abs = n < 0n ? -n : n;
  const frac = (abs % 100000000n)
    .toString()
    .padStart(8, "0")
    .replace(/0+$/, "")
    .padEnd(2, "0");
  return (
    (n < 0n ? "-" : "") +
    (abs / 100000000n).toLocaleString("en-US") +
    "." +
    frac
  );
}
export const formatCkb = amount;
export function shorten(value: string, size = 8) {
  return value.length <= size + 7
    ? value
    : value.slice(0, size) + "…" + value.slice(-6);
}
export function duration(seconds: number) {
  const n = Math.max(0, Math.ceil(seconds));
  return [Math.floor(n / 3600), Math.floor((n % 3600) / 60), n % 60]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
}
export function relative(time: number) {
  const s = Math.max(0, Math.floor((Date.now() - time) / 1000));
  return s < 60
    ? "Just now"
    : s < 3600
      ? Math.floor(s / 60) + "m ago"
      : s < 86400
        ? Math.floor(s / 3600) + "h ago"
        : Math.floor(s / 86400) + "d ago";
}
