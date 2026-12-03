"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export type Branch = { id: string; name: string };

// crm.my_branch_info() (block 094): the branch shown right now (null = all),
// whether the person is tied to it, and the list of branches.
export type BranchInfo = { current: string | null; fixed: boolean; branches: Branch[] };

const NONE: BranchInfo = { current: null, fixed: false, branches: [] };

// A database without block 094 answers with an error: no branches, and every
// branch control simply does not appear.
export function useBranches(enabled = true) {
  const [info, setInfo] = useState<BranchInfo | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      const { data, error } = await createClient().schema("crm").rpc("my_branch_info");
      if (!alive) return;
      const got = (data ?? null) as Partial<BranchInfo> | null;
      setInfo(
        error || !got
          ? NONE
          : { current: got.current ?? null, fixed: !!got.fixed, branches: Array.isArray(got.branches) ? got.branches : [] }
      );
    })();
    return () => {
      alive = false;
    };
  }, [enabled, version]);

  return { info, reload: () => setVersion((v) => v + 1) };
}
