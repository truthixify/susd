import type { State } from "./store.js";
const HOUR = 3600;
export const defaults = {
  addressCooldown: 12 * HOUR,
  dripIpMax: 3,
  dripIpWindow: 12 * HOUR,
  dripDaily: 200,
  channelIpCooldown: 24 * HOUR,
  channelDaily: 25,
  payIpMax: 5,
  payIpWindow: HOUR,
};
export type Limits = typeof defaults;
export type Action =
  | { kind: "drip"; lockHash: string }
  | { kind: "channel"; peerId: string }
  | { kind: "paytest" };
interface Rule {
  key: string;
  max: number;
  window: number;
}
export function rateRules(action: Action, ipHash: string, l: Limits): Rule[] {
  switch (action.kind) {
    case "drip":
      return [
        { key: "addr:" + action.lockHash, max: 1, window: l.addressCooldown },
        { key: "ip:drip:" + ipHash, max: l.dripIpMax, window: l.dripIpWindow },
        { key: "global:drip", max: l.dripDaily, window: 24 * HOUR },
      ];
    case "channel":
      return [
        { key: "ip:channel:" + ipHash, max: 1, window: l.channelIpCooldown },
        { key: "global:channel", max: l.channelDaily, window: 24 * HOUR },
      ];
    case "paytest":
      return [
        { key: "ip:paytest:" + ipHash, max: l.payIpMax, window: l.payIpWindow },
      ];
  }
}
export function activePeer(s: State, peerId: string) {
  return s.channelRequests.some(
    (c) =>
      c.peerId === peerId && !["CLOSED", "Closed", "failed"].includes(c.status),
  );
}
export function checkRate(s: State, rules: Rule[], now = Date.now()) {
  let nextAllowedAt = now;
  let reason = "";
  for (const rule of rules) {
    const active = s.rateEvents
      .filter((e) => e.key === rule.key && e.at + rule.window * 1000 > now)
      .sort((a, b) => a.at - b.at);
    if (active.length >= rule.max) {
      const until = active[active.length - rule.max].at + rule.window * 1000;
      if (until > nextAllowedAt) {
        nextAllowedAt = until;
        reason =
          rule.key
            .split(":")
            .slice(0, rule.key.startsWith("addr:") ? 1 : 2)
            .join(" ") + " limit reached";
      }
    }
  }
  return reason
    ? {
        allowed: false as const,
        reason,
        retryAfterSec: Math.ceil((nextAllowedAt - now) / 1000),
        nextAllowedAt,
      }
    : { allowed: true as const };
}
export function recordRate(s: State, rules: Rule[], now = Date.now()) {
  s.rateEvents = s.rateEvents.filter((e) => e.expiresAt > now);
  s.rateEvents.push(
    ...rules.map((r) => ({
      key: r.key,
      at: now,
      expiresAt: now + r.window * 1000,
    })),
  );
}
