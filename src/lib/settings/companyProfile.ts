"use client";

import { useEffect, useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useSettings } from "./SettingsProvider";
import type { Settings } from "./types";
import { readCompanyProfile, withCompany, type CompanyProfile } from "./companyFields";

// One request per building per page view: a contract prints in two copies.
const cache = new Map<string, Promise<CompanyProfile | null>>();

// After the requisites are edited in Settings.
export function forgetCompanyProfiles() {
  cache.clear();
}

function loadBuildingCompany(buildingId: string | null): Promise<CompanyProfile | null> {
  const key = buildingId ?? "-";
  let pending = cache.get(key);
  if (!pending) {
    pending = (async () => {
      const { data, error } = await createClient()
        .schema("crm")
        .rpc("building_company", { p_building: buildingId });
      // A database without block 095: the company settings as before.
      if (error) {
        cache.delete(key);
        return null;
      }
      return readCompanyProfile(data);
    })();
    cache.set(key, pending);
  }
  return pending;
}

// Settings for a document about one building (contract, receipt, report):
// the company fields are those of the legal entity that owns the building.
// `undefined` = not known yet / not about a building: the site's settings.
export function useCompanySettings(buildingId: string | null | undefined): Settings {
  const { settings } = useSettings();
  const [loaded, setLoaded] = useState<{ key: string; company: CompanyProfile | null } | null>(null);
  const key = buildingId === undefined ? null : (buildingId ?? "-");

  useEffect(() => {
    if (buildingId === undefined) return;
    let alive = true;
    void loadBuildingCompany(buildingId).then((company) => {
      if (alive) setLoaded({ key: buildingId ?? "-", company });
    });
    return () => {
      alive = false;
    };
  }, [buildingId]);

  return useMemo(
    () => (key !== null && loaded?.key === key ? withCompany(settings, loaded.company) : settings),
    [settings, key, loaded]
  );
}
