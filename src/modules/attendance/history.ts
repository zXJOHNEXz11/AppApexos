import type { PunchType } from './attendanceApi';

/** Marcación propia tal como la devuelve `/hr/self/attendance?flat=1`. */
export interface HistoryPunch {
  type: PunchType;
  date: string; // AAAA-MM-DD
  time: string; // HH:MM o HH:MM:SS
  extraMinutes: number;
}

/**
 * Franja nocturna: la misma por defecto de la nómina del servidor
 * (apps/api/src/modules/hr/service.js `night_start: "19:00"`, `night_end: "06:00"`).
 * La empresa puede cambiarla en sus parámetros de nómina; la liquidación oficial la hace
 * talento humano con esos parámetros.
 */
export const NIGHT_START_MINUTE = 19 * 60;
export const NIGHT_END_MINUTE = 6 * 60;

export interface HistoryDay {
  date: string;
  entrada: string | null;
  salida: string | null;
  /** Minutos laborados: entrada → fin, descontando el almuerzo si tiene sus dos marcas. */
  workedMinutes: number | null;
  dayMinutes: number | null;
  nightMinutes: number | null;
  lunchMinutes: number | null;
  /** Ciclos entrada → fin del día (más de uno si marcó en varias mallas). */
  cycles: number;
  extraMinutes: number;
  /** Extras del servidor separadas por franja (el tramo extra termina en la marca de fin). */
  extraDayMinutes: number;
  extraNightMinutes: number;
  /** Tiene entrada pero no fin: jornada sin cerrar. */
  open: boolean;
}

export interface HistorySummary {
  days: HistoryDay[];
  daysWorked: number;
  workedMinutes: number;
  dayMinutes: number;
  nightMinutes: number;
  extraMinutes: number;
  extraDayMinutes: number;
  extraNightMinutes: number;
  openDays: number;
}

const minutes = (hhmm: string | null): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** Minutos nocturnos dentro de [start, end), con minutos que pueden pasar de medianoche (hasta 2 días). */
export function nightMinutesIn(start: number, end: number, nightStart = NIGHT_START_MINUTE, nightEnd = NIGHT_END_MINUTE): number {
  let total = 0;
  for (let day = 0; day < 3; day++) {
    const base = day * 1440;
    for (const [a, b] of [[base, base + nightEnd], [base + nightStart, base + 1440]]) {
      total += Math.max(0, Math.min(end, b) - Math.max(start, a));
    }
  }
  return total;
}

/**
 * Resumen del historial con las marcas del día: horas laboradas separadas en diurnas y
 * nocturnas. Las marcas se recorren EN ORDEN y se suma cada tramo trabajado
 * (entrada → salida a almuerzo, retorno → fin, entrada → fin). Un día puede tener varios
 * ciclos (el servidor lleva la secuencia por malla): antes se tomaba la primera salida a
 * almuerzo y el último retorno, y todo lo del medio se contaba como almuerzo.
 * Una marca más temprana que la primera entrada se toma como jornada que pasó la medianoche.
 * Las extras son las que registró el servidor.
 */
export function summarizeHistory(punches: HistoryPunch[]): HistorySummary {
  const byDay = new Map<string, HistoryPunch[]>();
  for (const p of punches) {
    if (!p.date) continue;
    byDay.set(p.date, [...(byDay.get(p.date) ?? []), p]);
  }
  const days: HistoryDay[] = [...byDay.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, list]) => {
      const valid = list.filter((p) => minutes(p.time) !== null);
      const entradas = valid.filter((p) => p.type === 'entrada').map((p) => minutes(p.time)!);
      const anchor = entradas.length ? Math.min(...entradas) : 0;
      // Minuto del día; lo anterior a la primera entrada pasó la medianoche.
      const at = (p: HistoryPunch) => {
        const m = minutes(p.time)!;
        return m < anchor ? m + 1440 : m;
      };
      const ORDER: Record<PunchType, number> = { entrada: 0, inicio_almuerzo: 1, fin_almuerzo: 2, salida: 3 };
      const ordered = [...valid].sort((a, b) => at(a) - at(b) || ORDER[a.type] - ORDER[b.type]);

      const segments: [number, number][] = [];
      let lunchMinutes = 0;
      let hasLunch = false;
      let state: 'fuera' | 'trabajando' | 'almuerzo' = 'fuera';
      let since = 0;
      let cycles = 0;
      for (const p of ordered) {
        const t = at(p);
        if (p.type === 'entrada' && state === 'fuera') {
          cycles++;
          state = 'trabajando';
          since = t;
        } else if (p.type === 'inicio_almuerzo' && state === 'trabajando') {
          segments.push([since, t]);
          state = 'almuerzo';
          since = t;
        } else if (p.type === 'fin_almuerzo' && state === 'almuerzo') {
          lunchMinutes += t - since;
          hasLunch = true;
          state = 'trabajando';
          since = t;
        } else if (p.type === 'salida' && state !== 'fuera') {
          if (state === 'trabajando') segments.push([since, t]);
          state = 'fuera';
        }
      }
      const salidas = ordered.filter((p) => p.type === 'salida');
      const entrada = ordered.find((p) => p.type === 'entrada')?.time ?? null;
      const salida = salidas.length ? salidas[salidas.length - 1].time : null;
      const closed = entrada !== null && salida !== null;

      // Extras: el servidor guarda los minutos en la marca. En el fin, el tramo extra es
      // [fin - extra, fin] (de la hora de fin de la malla a la marca); en la entrada, [entrada, entrada + extra].
      let extraNightMinutes = 0;
      let extraTotal = 0;
      for (const p of ordered) {
        const extra = Math.max(0, Math.round(p.extraMinutes || 0));
        if (!extra) continue;
        extraTotal += extra;
        const t = at(p);
        let [a, b] = p.type === 'entrada' ? [t, t + extra] : [t - extra, t];
        if (a < 0) { a += 1440; b += 1440; }
        extraNightMinutes += nightMinutesIn(a, b);
      }

      let workedMinutes: number | null = null;
      let nightMinutes: number | null = null;
      if (closed) {
        workedMinutes = segments.reduce((n, [a, b]) => n + Math.max(0, b - a), 0);
        nightMinutes = segments.reduce((n, [a, b]) => n + nightMinutesIn(a, b), 0);
      }
      return {
        date,
        entrada,
        salida,
        workedMinutes,
        nightMinutes,
        dayMinutes: workedMinutes === null ? null : workedMinutes - (nightMinutes ?? 0),
        lunchMinutes: hasLunch ? lunchMinutes : null,
        cycles,
        extraMinutes: extraTotal,
        extraDayMinutes: extraTotal - extraNightMinutes,
        extraNightMinutes,
        // Abierta: tiene entrada y el último ciclo no se cerró con fin de jornada.
        open: entrada !== null && state !== 'fuera',
      };
    });
  return {
    days,
    daysWorked: days.filter((d) => d.entrada !== null).length,
    workedMinutes: days.reduce((n, d) => n + (d.workedMinutes ?? 0), 0),
    dayMinutes: days.reduce((n, d) => n + (d.dayMinutes ?? 0), 0),
    nightMinutes: days.reduce((n, d) => n + (d.nightMinutes ?? 0), 0),
    extraMinutes: days.reduce((n, d) => n + d.extraMinutes, 0),
    extraDayMinutes: days.reduce((n, d) => n + d.extraDayMinutes, 0),
    extraNightMinutes: days.reduce((n, d) => n + d.extraNightMinutes, 0),
    openDays: days.filter((d) => d.open).length,
  };
}

/** 1 h 05 min · 45 min · 0 min */
export function formatDuration(totalMinutes: number): string {
  const m = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${String(r).padStart(2, '0')} min` : `${h} h`;
}
