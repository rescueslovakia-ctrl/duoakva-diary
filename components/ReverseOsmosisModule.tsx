"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Aquarium } from "@/components/AquariumsModule";
import { createClient } from "@/lib/supabase/client";
import {
  capacityRemaining, measurementValues, membraneRejection, productionRateDropped, roParameterKeys,
  roParameters, roQualityAlerts, samplingPoints, type RoLimit, type RoMeasurement, type RoParameter,
  type RoProduction, type SamplingPoint,
} from "@/lib/reverseOsmosis";

type Stage = {
  id: string;
  name: string;
  manufacturer: string | null;
  model: string | null;
  position: number;
  installed_on: string;
  last_replaced_on: string | null;
  interval_months: number | null;
  capacity_l: number | null;
  replacement_cost: number | null;
  due_on: string | null;
  remind: boolean;
  archived: boolean;
};
type Service = { id: string; stage_name: string; replaced_on: string; notes: string | null };
type Records = { measurements: RoMeasurement[]; stages: Stage[]; service: Service[]; production: RoProduction[]; limits: RoLimit[] };
type EntryTable = "ro_measurements" | "ro_filter_stages" | "ro_service" | "ro_production" | "ro_quality_limits";
type Mutation = () => PromiseLike<{ error: { code?: string } | null }>;

const dateLabel = (value: string) => new Date(value.length === 10 ? value + "T12:00:00" : value)
  .toLocaleDateString("sk-SK");
const dateTimeLabel = (value: string) => new Date(value).toLocaleString("sk-SK");
const numberLabel = new Intl.NumberFormat("sk-SK", { maximumFractionDigits: 2 });
const getText = (data: FormData, key: string) => String(data.get(key) ?? "").trim();
const getNumber = (data: FormData, key: string) => {
  const value = getText(data, key);
  return value === "" ? null : Number(value);
};
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bratislava" });
const localDateTime = () => {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function PointOptions() {
  return <>{Object.entries(samplingPoints).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</>;
}

function ParameterOptions() {
  return <>{roParameterKeys.map(key => <option key={key} value={key}>{roParameters[key].filter(Boolean).join(" · ")}</option>)}</>;
}

function NumberField({ name, label, value, min = 0, max = 1000000, step = "any", required = false }: {
  name: string; label: string; value?: number | null; min?: number; max?: number; step?: string; required?: boolean;
}) {
  return <label>{label}<input type="number" name={name} defaultValue={value ?? ""} min={min} max={max} step={step} required={required}/></label>;
}

function History({ entries, empty, render }: {
  entries: { id: string }[]; empty: string; render: (id: number) => ReactNode;
}) {
  const [shown, setShown] = useState(20);
  if (!entries.length) return <p className="muted">{empty}</p>;
  return <>
    <ul>{entries.slice(0, shown).map((entry, index) => <li key={entry.id}>{render(index)}</li>)}</ul>
    {entries.length > shown && <button type="button" onClick={() => setShown(shown + 20)}>Zobraziť ďalšie záznamy</button>}
  </>;
}

function StageForm({ stage, nextPosition, busy, onSave, onCancel }: {
  stage?: Stage; nextPosition: number; busy: boolean;
  onSave: (event: FormEvent<HTMLFormElement>) => void; onCancel: () => void;
}) {
  return <form className="form" onSubmit={onSave}>
    <label>Názov<input name="name" required maxLength={120} defaultValue={stage?.name}/></label>
    <NumberField name="position" label="Poradie" value={stage?.position ?? nextPosition} min={1} max={500} step="1" required/>
    <label>Výrobca<input name="manufacturer" maxLength={120} defaultValue={stage?.manufacturer ?? ""}/></label>
    <label>Model<input name="model" maxLength={120} defaultValue={stage?.model ?? ""}/></label>
    <label>Dátum inštalácie<input name="installed_on" type="date" required max={stage?.last_replaced_on ?? today()} defaultValue={stage?.installed_on ?? today()}/></label>
    <NumberField name="interval_months" label="Interval výmeny (mesiace)" value={stage?.interval_months} min={1} max={120} step="1"/>
    <NumberField name="capacity_l" label="Limit vyrobenej vody (l)" value={stage?.capacity_l} min={0.01}/>
    <NumberField name="replacement_cost" label="Cena výmeny (€)" value={stage?.replacement_cost}/>
    <label><input name="remind" type="checkbox" defaultChecked={stage?.remind ?? true}/> Pripomenúť dátum výmeny v Úlohách</label>
    <div className="form-actions"><button className="primary" disabled={busy}>Uložiť stupeň</button>
      <button type="button" onClick={onCancel} disabled={busy}>Zrušiť</button></div>
  </form>;
}

export default function ReverseOsmosisModule({ aquariums }: { aquariums: Aquarium[] }) {
  const [selectedId, setSelectedId] = useState("");
  const aquariumId = aquariums.find(aquarium => aquarium.id === selectedId)?.id ?? aquariums[0]?.id;
  if (!aquariumId) return null;
  return <>
    <section className="card">
      <h3>Reverzná osmóza</h3>
      <div className="form"><label>Akvárium<select value={aquariumId} onChange={event => setSelectedId(event.target.value)}>
        {aquariums.map(aquarium => <option key={aquarium.id} value={aquarium.id}>{aquarium.name}</option>)}
      </select></label></div>
    </section>
    <OsmosisRecords key={aquariumId} aquariumId={aquariumId}/>
  </>;
}

function OsmosisRecords({ aquariumId }: { aquariumId: string }) {
  const client = useMemo(() => createClient(), []);
  const [records, setRecords] = useState<Records | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [stageEditor, setStageEditor] = useState<string | null>(null);
  const [serviceEditor, setServiceEditor] = useState<string | null>(null);
  const [point, setPoint] = useState<SamplingPoint>("inlet");
  const [parameter, setParameter] = useState<RoParameter>("tds");

  async function getRows<T>(table: EntryTable, order: string, ascending = false) {
    const rows: T[] = [];
    const pageSize = 250;
    for (let offset = 0; ; offset += pageSize) {
      const query = client.from(table).select("*").eq("aquarium_id", aquariumId).order(order, { ascending });
      if (table === "ro_production") query.order("created_at", { ascending: false });
      const { data, error } = await query.order(table === "ro_quality_limits" ? "parameter" : "id")
        .range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...data as T[]);
      if (data.length < pageSize) return rows;
    }
  }

  async function load() {
    try {
      const [measurements, stages, service, production, limits] = await Promise.all([
        getRows<RoMeasurement>("ro_measurements", "measured_at"),
        getRows<Stage>("ro_filter_stages", "position", true),
        getRows<Service>("ro_service", "replaced_on"),
        getRows<RoProduction>("ro_production", "produced_on"),
        getRows<RoLimit>("ro_quality_limits", "sampling_point", true),
      ]);
      setRecords({ measurements, stages, service, production, limits });
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }

  useEffect(() => { void load(); }, [aquariumId]);

  async function mutate(action: Mutation, onSuccess?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setMessage("");
    try {
      const { error } = await action();
      if (error) {
        setMessage(error.code === "23505" ? "Výmena tohto filtra je v tento deň už zaznamenaná." : "Záznam sa nepodarilo uložiť. Skontroluj zadané údaje.");
        return;
      }
      onSuccess?.();
      await load();
      setMessage("Zmeny boli uložené.");
    } catch {
      setMessage("Zápis sa nepodarilo overiť. Pred opakovaním obnov záznamy.");
    } finally {
      setSaving(false);
      inFlight.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, action: (data: FormData) => ReturnType<Mutation>, onSuccess?: () => void) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void mutate(() => action(data), () => { form.reset(); onSuccess?.(); });
  }

  function saveMeasurement(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values = Object.fromEntries(roParameterKeys.map(key => [key, getNumber(data, key)]));
    if (Object.values(values).every(value => value === null)) {
      setMessage("Zadaj aspoň jeden nameraný parameter.");
      return;
    }
    const samplingPoint = getText(data, "sampling_point") as SamplingPoint;
    submit(event, () => client.from("ro_measurements").insert({
      aquarium_id: aquariumId, sampling_point: samplingPoint, ...values,
      measured_at: new Date(getText(data, "measured_at")).toISOString(), notes: getText(data, "notes") || null,
    }), () => setPoint(samplingPoint));
  }

  function saveStage(event: FormEvent<HTMLFormElement>, stage?: Stage) {
    submit(event, data => {
      const fields = {
        name: getText(data, "name"), manufacturer: getText(data, "manufacturer") || null,
        model: getText(data, "model") || null, position: getNumber(data, "position"),
        installed_on: getText(data, "installed_on"), interval_months: getNumber(data, "interval_months"),
        capacity_l: getNumber(data, "capacity_l"), replacement_cost: getNumber(data, "replacement_cost"),
        remind: data.has("remind"),
      };
      return stage ? client.from("ro_filter_stages").update(fields).eq("id", stage.id).eq("aquarium_id", aquariumId)
        : client.from("ro_filter_stages").insert({ aquarium_id: aquariumId, ...fields });
    }, () => setStageEditor(null));
  }

  if (!records || loadError) return <section className="card">
    {loadError ? <><p role="alert">Záznamy RO sa nepodarilo načítať.</p><button type="button" onClick={() => void load()}>Skúsiť znova</button></>
      : <p role="status">Načítavam záznamy RO…</p>}
  </section>;

  const { measurements, stages, production, service, limits } = records;
  const activeStages = stages.filter(stage => !stage.archived);
  const nextPosition = Math.min(500, 1 + Math.max(0, ...activeStages.map(stage => stage.position)));
  const rows = measurements.filter(row => row.sampling_point === point);
  const chart = rows.filter(row => row[parameter] != null).slice().reverse()
    .map(row => ({ time: Date.parse(row.measured_at), value: row[parameter] }));
  const serviceMarkers = [...new Set(service.map(entry => entry.replaced_on))]
    .map(date => ({ date, time: Date.parse(date + "T12:00:00") }))
    .filter(marker => chart.length > 1 && marker.time >= chart[0].time && marker.time <= chart[chart.length - 1].time);
  const latestRejection = membraneRejection(measurements);
  const totalLiters = production.reduce((total, row) => total + row.product_l, 0);
  const alerts = roQualityAlerts(measurements, limits);
  const rateDropped = productionRateDropped(production);
  const reminderHorizon = new Date(Date.parse(today()) + 7 * 86400000).toISOString().slice(0, 10);

  return <>
    {message && <div className="notice" role="status">{message}</div>}
    {(alerts.length > 0 || rateDropped || latestRejection) && <section className="card">
      <h3>Vyhodnotenie RO</h3>
      {latestRejection && <p>Záchyt TDS membránou <b>{numberLabel.format(latestRejection.percent)} %</b> ({dateTimeLabel(latestRejection.measuredAt)}).
        Výpočet porovnáva vzorky vstupnej vody a vody za membránou odobraté najviac hodinu od seba.</p>}
      {alerts.map(alert => <p className="notice" key={alert}>{alert}</p>)}
      {rateDropped && <p className="notice">Priemerná produkcia za hodinu pri posledných troch záznamoch s trvaním klesla o viac ako 20 %. Porovnaj tlak a skontroluj zanesenie filtrov.</p>}
    </section>}

    <section className="card">
      <h3>Nové meranie RO</h3>
      <form className="form" onSubmit={saveMeasurement}>
        <label>Miesto odberu vzorky<select name="sampling_point"><PointOptions/></select></label>
        <label>Dátum a čas odberu<input type="datetime-local" name="measured_at" required defaultValue={localDateTime()}/></label>
        {roParameterKeys.map(key => <NumberField key={key} name={key}
          label={roParameters[key].filter(Boolean).join(" · ")} max={key === "ph" ? 14 : undefined}/>)}
        <label>Poznámka<textarea name="notes" maxLength={2000}/></label>
        <div className="form-actions"><button className="primary" disabled={saving}>Uložiť meranie</button></div>
      </form>
    </section>

    <section className="card">
      <h3>História a vývoj kvality RO vody</h3>
      <div className="form">
        <label>Miesto odberu vzorky<select value={point} onChange={event => setPoint(event.target.value as SamplingPoint)}><PointOptions/></select></label>
        <label>Parameter<select value={parameter} onChange={event => setParameter(event.target.value as RoParameter)}><ParameterOptions/></select></label>
      </div>
      {chart.length ? <div style={{ width: "100%", height: 260 }}>
        <ResponsiveContainer><LineChart data={chart}>
          <CartesianGrid strokeDasharray="3 5" vertical={false}/>
          <XAxis type="number" dataKey="time" domain={["dataMin", "dataMax"]} tickFormatter={value => dateLabel(new Date(value).toISOString())}/>
          <YAxis unit={roParameters[parameter][1] ? " " + roParameters[parameter][1] : undefined}/>
          <Tooltip labelFormatter={value => dateTimeLabel(new Date(value).toISOString())}/>
          {serviceMarkers.map(marker => <ReferenceLine key={marker.date} x={marker.time} stroke="#b45309" strokeDasharray="4 4"/>)}
          <Line dataKey="value" name={roParameters[parameter][0]} unit={" " + roParameters[parameter][1]} stroke="#13836d" strokeWidth={2}/>
        </LineChart></ResponsiveContainer>
      </div> : <p className="muted">Pre tento parameter zatiaľ chýbajú merania.</p>}
      {serviceMarkers.length > 0 && <p className="muted">Prerušované čiary označujú výmeny filtrov: {serviceMarkers.map(marker => dateLabel(marker.date)).join(", ")}.</p>}
      <History key={point} entries={rows} empty="Pre toto miesto zatiaľ chýbajú merania." render={index => {
        const row = rows[index];
        return <><b>{dateTimeLabel(row.measured_at)}</b> · {measurementValues(row)}{row.notes && <div>{row.notes}</div>}</>;
      }}/>
    </section>

    <section className="card">
      <h3>Filtračné stupne a údržba</h3>
      <button type="button" onClick={() => setStageEditor("new")} disabled={saving}>Pridať filtračný stupeň</button>
      {stageEditor === "new" && <StageForm nextPosition={nextPosition} busy={saving} onSave={saveStage} onCancel={() => setStageEditor(null)}/>}
      {!activeStages.length && <p className="muted">Zatiaľ nemáš nastavené filtračné stupne.</p>}
      {activeStages.map(stage => {
        const lastService = stage.last_replaced_on ?? stage.installed_on;
        const remaining = capacityRemaining(production, stage.capacity_l, lastService);
        const nearDate = stage.due_on && stage.due_on <= reminderHorizon;
        return <article className="card" key={stage.id}>
          <h4>{stage.position}. {stage.name}</h4>
          {(stage.manufacturer || stage.model) && <p>{[stage.manufacturer, stage.model].filter(Boolean).join(" ")}</p>}
          <p>Inštalácia {dateLabel(stage.installed_on)} · Posledná výmena {stage.last_replaced_on ? dateLabel(stage.last_replaced_on) : "neevidovaná"}</p>
          <p>Ďalšia výmena {stage.due_on ? dateLabel(stage.due_on) : "bez termínu"}
            {stage.interval_months && ` · Interval ${stage.interval_months} mes.`}
            {stage.replacement_cost != null && ` · Cena ${numberLabel.format(stage.replacement_cost)} €`}</p>
          {nearDate && <p className="notice">{stage.due_on! < today() ? "Výmena je po termíne." : "Výmena je naplánovaná do siedmich dní."}</p>}
          {remaining != null && <p className={remaining <= (stage.capacity_l ?? 0) * 0.1 ? "notice" : undefined}>
            {remaining <= 0 ? "Dosiahnutý limit vyrobenej vody." : `Do limitu zostáva ${numberLabel.format(remaining)} l.`}
          </p>}
          <div className="form-actions">
            <button type="button" onClick={() => setStageEditor(stage.id)} disabled={saving}>Upraviť</button>
            <button type="button" onClick={() => setServiceEditor(stage.id)} disabled={saving}>Zaznamenať výmenu</button>
            <button type="button" disabled={saving} onClick={() => {
              if (confirm("Archivovať filtračný stupeň? História výmen ostane dostupná.")) {
                void mutate(() => client.from("ro_filter_stages").update({ archived: true }).eq("id", stage.id).eq("aquarium_id", aquariumId));
              }
            }}>Archivovať</button>
          </div>
          {stageEditor === stage.id && <StageForm stage={stage} nextPosition={nextPosition} busy={saving} onSave={event => saveStage(event, stage)} onCancel={() => setStageEditor(null)}/>}
          {serviceEditor === stage.id && <form className="form" onSubmit={event => submit(event, data => client.from("ro_service").insert({
            aquarium_id: aquariumId, stage_id: stage.id, replaced_on: getText(data, "replaced_on"), notes: getText(data, "notes") || null,
          }), () => setServiceEditor(null))}>
            <label>Dátum výmeny<input type="date" name="replaced_on" min={stage.installed_on} max={today()} defaultValue={today()} required/></label>
            <label>Poznámka<textarea name="notes" maxLength={2000}/></label>
            <div className="form-actions"><button className="primary" disabled={saving}>Uložiť výmenu</button>
              <button type="button" onClick={() => setServiceEditor(null)} disabled={saving}>Zrušiť</button></div>
          </form>}
        </article>;
      })}
      <h4>História výmen filtrov</h4>
      <History entries={service} empty="Zatiaľ neeviduješ žiadne výmeny." render={index => {
        const entry = service[index];
        return <><b>{dateLabel(entry.replaced_on)}</b> · {entry.stage_name}{entry.notes && <div>{entry.notes}</div>}</>;
      }}/>
    </section>

    <section className="card">
      <h3>Výroba RO vody</h3>
      <p>Celková evidovaná produkcia <b>{numberLabel.format(totalLiters)} l</b></p>
      <form className="form" onSubmit={event => submit(event, data => client.from("ro_production").insert({
        aquarium_id: aquariumId, produced_on: getText(data, "produced_on"), product_l: getNumber(data, "product_l"),
        waste_l: getNumber(data, "waste_l"), tds: getNumber(data, "tds"), pressure_bar: getNumber(data, "pressure_bar"),
        duration_min: getNumber(data, "duration_min"), notes: getText(data, "notes") || null,
      }))}>
        <label>Dátum výroby<input type="date" name="produced_on" required max={today()} defaultValue={today()}/></label>
        <NumberField name="product_l" label="Vyrobená voda (l)" min={0.01} required/>
        <NumberField name="waste_l" label="Odpadová voda (l)"/>
        <NumberField name="tds" label="TDS vyrobenej vody (ppm)"/>
        <NumberField name="pressure_bar" label="Tlak (bar)"/>
        <NumberField name="duration_min" label="Trvanie výroby (min)" min={0.01}/>
        <label>Poznámka<textarea name="notes" maxLength={2000}/></label>
        <div className="form-actions"><button className="primary" disabled={saving}>Uložiť výrobu</button></div>
      </form>
      <History entries={production} empty="Zatiaľ neeviduješ výrobu RO vody." render={index => {
        const row = production[index];
        const details = [`${row.product_l} l vyrobených`,
          row.waste_l != null && `${row.waste_l} l odpadu`, row.tds != null && `TDS ${row.tds} ppm`,
          row.pressure_bar != null && `${row.pressure_bar} bar`,
          row.duration_min != null && `${numberLabel.format(60 * row.product_l / row.duration_min)} l/h`].filter(Boolean);
        return <><b>{dateLabel(row.produced_on)}</b> · {details.join(" · ")}{row.notes && <div>{row.notes}</div>}</>;
      }}/>
    </section>

    <section className="card">
      <h3>Limity kvality RO vody</h3>
      <form className="form" onSubmit={event => submit(event, data => client.from("ro_quality_limits").upsert({
        aquarium_id: aquariumId, sampling_point: getText(data, "sampling_point"),
        parameter: getText(data, "parameter"), max_value: getNumber(data, "max_value"),
      }))}>
        <label>Miesto odberu vzorky<select name="sampling_point"><PointOptions/></select></label>
        <label>Parameter<select name="parameter"><ParameterOptions/></select></label>
        <NumberField name="max_value" label="Horný limit" required/>
        <div className="form-actions"><button className="primary" disabled={saving}>Uložiť limit</button></div>
      </form>
      {limits.length > 0 && <ul>{limits.map(limit => <li key={limit.sampling_point + limit.parameter}>
        {samplingPoints[limit.sampling_point]} · {roParameters[limit.parameter][0]} ≤ {limit.max_value} {roParameters[limit.parameter][1]}{" "}
        <button type="button" disabled={saving} onClick={() => void mutate(() => client.from("ro_quality_limits").delete()
          .eq("aquarium_id", aquariumId).eq("sampling_point", limit.sampling_point).eq("parameter", limit.parameter))}>Zrušiť limit</button>
      </li>)}</ul>}
    </section>
  </>;
}
