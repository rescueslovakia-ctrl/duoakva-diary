import test from "node:test";
import assert from "node:assert/strict";
import {
  capacityRemaining, membraneRejection, photoRoContext, productionRateDropped, roQualityAlerts,
} from "../lib/reverseOsmosis.ts";

const reading = (sampling_point, time, values) => ({
  sampling_point, measured_at: `2026-12-04T${time}:00Z`, ...values,
});

test("membrane rejection uses a nearby positive inlet reading and preserves zero TDS", () => {
  const membrane = reading("membrane", "12:00", { tds: 0 });
  const old = reading("inlet", "10:00", { tds: 300 });
  const zero = reading("inlet", "11:59", { tds: 0 });
  const comparable = reading("inlet", "11:50", { tds: 600 });
  assert.equal(membraneRejection([membrane, zero, old]), null);
  assert.deepEqual(membraneRejection([membrane, zero, comparable, old]), {
    percent: 100, measuredAt: membrane.measured_at,
  });
  assert.equal(membraneRejection([{ ...membrane, tds: 12 }, comparable]).percent, 98);
});

test("quality thresholds use each parameter's latest value at the selected sampling point", () => {
  const reads = [
    reading("inlet", "12:30", { tds: 600 }),
    reading("di", "12:20", { ph: 7 }),
    reading("di", "12:10", { tds: 0, sio2: 0.4 }),
    reading("di", "12:00", { tds: 6 }),
  ];
  assert.deepEqual(roQualityAlerts(reads, [
    { sampling_point: "di", parameter: "tds", max_value: 0 },
    { sampling_point: "di", parameter: "sio2", max_value: 0.2 },
  ]), ["Za DI filtrom: SiO₂ 0.4 mg/l (limit 0.2). Skontroluj DI živicu."]);
});

test("capacity uses production from the last service date and throughput uses observed duration", () => {
  assert.equal(capacityRemaining([
    { produced_on: "2026-12-03", product_l: 50 },
    { produced_on: "2026-12-04", product_l: 20 },
  ], 100, "2026-12-04"), 80);
  const runs = [30, 30, 30, 60, 60, 60].map(product_l => ({ product_l, duration_min: 60 }));
  assert.equal(productionRateDropped(runs), true);
  assert.equal(productionRateDropped(runs.slice(0, 5)), false);
  assert.equal(productionRateDropped(runs.map(run => ({ ...run, duration_min: run.product_l }))), false);
});

test("photo diagnostics keep RO context distinct and exclude free-form measurement notes", () => {
  const text = photoRoContext([
    reading("di", "12:00", { tds: 0, notes: "private user note" }),
    reading("inlet", "11:40", { tds: 340 }),
  ], ["2026-11-30"]);
  assert.match(text, /Za DI filtrom.*TDS 0 ppm/);
  assert.match(text, /Vstupná voda.*TDS 340 ppm/);
  assert.match(text, /2026-11-30/);
  assert.match(text, /oddelene od meraní vody v akváriu/);
  assert.doesNotMatch(text, /private user note/);
  assert.equal(photoRoContext([]), "");
});
