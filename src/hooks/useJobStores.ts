import { useEffect, useReducer, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CronJobItem } from "../types";

interface Store {
  jobs: CronJobItem[];
  refreshedAt: number;
  error?: string;
}

const changed = "dermes-jobs-invalidated";
export function invalidateJobs(profileId: string, botId?: string) {
  window.dispatchEvent(new CustomEvent(changed, { detail: { profileId, botId } }));
}

// Publish each owner independently. A failed or stale response must never inherit a previous count.
export function useJobStores(profileId: string, owners: string[], native: boolean) {
  const scope = JSON.stringify([profileId, owners, native]);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  const key = JSON.stringify([scope, revision]);
  const [data, setData] = useState<{ key: string; stores: Map<string, Store> }>();
  useEffect(() => {
    const update = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail.profileId === profileId && (!detail.botId || owners.includes(detail.botId))) refresh();
    };
    window.addEventListener(changed, update);
    return () => window.removeEventListener(changed, update);
  }, [scope]);
  useEffect(() => {
    let live = true;
    for (const owner of owners) {
      const publish = (store: Store) => {
        if (live) setData(prev => ({ key, stores: new Map(prev?.key === key ? prev.stores : []).set(owner, store) }));
      };
      void invoke<CronJobItem[]>("fetch_jobs", { profileId, botId: owner, expectedTransport: native ? "gateway" : "api" })
        .then(rows => publish({ jobs: rows.map(row => ({ ...row, botId: owner })), refreshedAt: Date.now() }))
        .catch(err => publish({ error: typeof err === "string" && err || "failed", jobs: [], refreshedAt: Date.now() }));
    }
    return () => { live = false; };
  }, [key]);
  return data?.key === key ? data.stores : new Map<string, Store>();
}
