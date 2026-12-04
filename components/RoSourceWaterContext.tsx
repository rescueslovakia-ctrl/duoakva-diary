"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { measurementValues, samplingPoints, type RoMeasurement } from "@/lib/reverseOsmosis";

export default function RoSourceWaterContext({ aquariumId }: { aquariumId: string }) {
  const [row, setRow] = useState<RoMeasurement | null>(null);

  useEffect(() => {
    let active = true;
    const client = createClient();
    void client.from("ro_measurements").select("*").eq("aquarium_id", aquariumId)
      .in("sampling_point", ["membrane", "di", "remineralized"]).lte("measured_at", new Date().toISOString())
      .order("measured_at", { ascending: false }).limit(1).maybeSingle().then(({ data, error }) => {
        if (active && !error) setRow(data as RoMeasurement | null);
      });
    return () => { active = false; };
  }, [aquariumId]);

  if (!row) return null;
  return <section className="notice">
    <b>Reverzná osmóza · Zdrojová voda</b>
    <div>{samplingPoints[row.sampling_point]} · {new Date(row.measured_at).toLocaleString("sk-SK")}</div>
    <div>{measurementValues(row)}</div>
    <div>Pri podozrení na problém po výmene vody over, či bola použitá táto zdrojová voda.</div>
  </section>;
}
