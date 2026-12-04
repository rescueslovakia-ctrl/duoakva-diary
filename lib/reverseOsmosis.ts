export const samplingPoints = {
  inlet: "Vstupná voda",
  membrane: "Za RO membránou",
  di: "Za DI filtrom",
  remineralized: "Po remineralizácii",
} as const;

export const roParameters = {
  tds: ["TDS", "ppm"],
  ec: ["Vodivosť", "µS/cm"],
  gh: ["GH", "°dGH"],
  kh: ["KH", "°dKH"],
  sio2: ["SiO₂", "mg/l"],
  no3: ["NO₃", "mg/l"],
  po4: ["PO₄", "mg/l"],
  ph: ["pH", ""],
  chlorine: ["Chlór", "mg/l"],
} as const;

export type SamplingPoint = keyof typeof samplingPoints;
export type RoParameter = keyof typeof roParameters;
export const roParameterKeys = Object.keys(roParameters) as RoParameter[];
export type RoMeasurement = {
  id: string;
  measured_at: string;
  sampling_point: SamplingPoint;
  notes: string | null;
} & Record<RoParameter, number | null>;

export type RoLimit = { sampling_point: SamplingPoint; parameter: RoParameter; max_value: number };
export type RoProduction = {
  id: string;
  produced_on: string;
  product_l: number;
  waste_l: number | null;
  tds: number | null;
  pressure_bar: number | null;
  duration_min: number | null;
  notes: string | null;
};

export function measurementValues(row: RoMeasurement) {
  return roParameterKeys.flatMap(key => {
    const value = row[key];
    const [label, unit] = roParameters[key];
    return value == null ? [] : [`${label} ${value}${unit ? " " + unit : ""}`];
  }).join(" · ");
}

export function membraneRejection(rows: RoMeasurement[]) {
  // The caller supplies newest-first readings.
  const membrane = rows.find(row => row.sampling_point === "membrane" && row.tds != null);
  if (!membrane) return null;
  const distance = (row: RoMeasurement) => Math.abs(Date.parse(row.measured_at) - Date.parse(membrane.measured_at));
  const inlet = rows.filter(row => row.sampling_point === "inlet" && (row.tds ?? 0) > 0 && distance(row) <= 3600000)
    .sort((a, b) => distance(a) - distance(b))[0];
  return inlet ? { percent: 100 * (1 - membrane.tds! / inlet.tds!), measuredAt: membrane.measured_at } : null;
}

export function roQualityAlerts(rows: RoMeasurement[], limits: RoLimit[]) {
  return limits.flatMap(limit => {
    const row = rows.find(row => row.sampling_point === limit.sampling_point && row[limit.parameter] != null);
    const value = row?.[limit.parameter];
    if (value == null || value <= limit.max_value) return [];
    const [label, unit] = roParameters[limit.parameter];
    const advice = limit.sampling_point === "di" ? "Skontroluj DI živicu."
      : limit.sampling_point === "membrane" ? "Skontroluj membránu a vstupnú vodu."
      : limit.sampling_point === "remineralized" ? "Skontroluj dávku remineralizácie a meranie zopakuj."
      : "Prever kvalitu vstupnej vody.";
    return [`${samplingPoints[limit.sampling_point]}: ${label} ${value} ${unit} (limit ${limit.max_value}). ${advice}`];
  });
}

export function productionRateDropped(rows: RoProduction[]) {
  const rates = rows.flatMap(row => row.duration_min ? [60 * row.product_l / row.duration_min] : []).slice(0, 6);
  if (rates.length < 6) return false;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  return sum(rates.slice(0, 3)) < 0.8 * sum(rates.slice(3));
}

export function capacityRemaining(rows: RoProduction[], capacity: number | null, serviceDate: string) {
  if (capacity == null) return null;
  return capacity - rows.reduce((total, row) => total + (row.produced_on >= serviceDate ? row.product_l : 0), 0);
}

export function photoRoContext(rows: RoMeasurement[], serviceDates: string[] = []) {
  const readings = new Map<SamplingPoint, RoMeasurement[]>();
  for (const row of rows) {
    const pointRows = readings.get(row.sampling_point) ?? [];
    if (pointRows.length < 3) readings.set(row.sampling_point, [...pointRows, row]);
  }
  if (!readings.size && !serviceDates.length) return "";
  const samples = [...readings.entries()].map(([point, pointRows]) =>
    `${samplingPoints[point]}: ${pointRows.map(row => `${row.measured_at} (${measurementValues(row)})`).join("; ")}`);
  if (serviceDates.length) samples.push(`Posledné dátumy výmen filtrov RO: ${serviceDates.join(", ")}`);
  return `\nKONTEXT ZDROJOVEJ VODY (reverzná osmóza). ${samples.join(". ")}. Sú to vzorky a servis RO. Hodnoť ich oddelene od meraní vody v akváriu. Použitie tejto vody pri konkrétnej výmene vody nie je potvrdené; nespájaj ju automaticky so stavom nádrže.`;
}
