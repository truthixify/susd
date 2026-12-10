import { useEffect, useState } from "react";
import type { SusdService } from "../../src/service";
type Json<T> = T extends bigint
  ? string
  : T extends object
    ? { [K in keyof T]: Json<T[K]> }
    : T;
export type Result<K extends keyof SusdService> = SusdService[K] extends (
  ...args: never[]
) => infer R
  ? Json<Awaited<R>>
  : never;
export type Config = Result<"publicConfig">;
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly nextAllowedAt?: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(path, {
    signal,
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await r.json();
  if (!r.ok)
    throw new ApiError(
      data.error ?? "Request failed",
      r.status,
      data.nextAllowedAt,
    );
  return data;
}
export function useResource<T>(path: string, revision: number, interval = 0) {
  const [value, set] = useState<T | null>(null),
    [error, fail] = useState("");
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const r = await api<T>(path, undefined, ctrl.signal);
        if (!ctrl.signal.aborted) {
          set(r);
          fail("");
        }
      } catch (e) {
        if (!ctrl.signal.aborted) fail((e as Error).message);
      } finally {
        if (!ctrl.signal.aborted && interval)
          timer = setTimeout(refresh, interval);
      }
    }
    void refresh();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [path, revision, interval]);
  return { value, error };
}
