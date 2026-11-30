import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayIso } from '../core/format';
import { mergeMarks } from '../modules/attendance/marks';
import { nextPunch, PUNCH_LADDER, type PunchType, type ServerPunch } from '../modules/attendance/attendanceApi';
import { ApiException } from '../services/apiClient';
import { db, type OutboxEntry } from '../storage/db';
import { outboxDao } from './outboxDao';
import { OutboxRequests } from './outboxRequests';
import type { OutboxSender } from './sender';
import { OutboxSyncer } from './syncer';

/**
 * Prueba de estrés de la marcación: cientos de jornadas con todo lo que pasa en la calle
 * (servidor lento, respuesta perdida DESPUÉS de guardar, errores 5xx, lista del servidor que
 * sale antes de guardar y llega tarde, la persona tocando apenas aparece el botón).
 * El "servidor" aplica las mismas reglas que producción: escalera estricta e idempotencia.
 * Invariantes: el servidor nunca rechaza una marcación de la app, nunca hay pasos repetidos,
 * no quedan operaciones fallidas y la jornada termina completa.
 */
const USER = '7';

class LadderServer implements OutboxSender {
  punches: { type: string; key: string }[] = [];
  rejected: string[] = [];
  /** Probabilidades de falla por envío. */
  lostAfterSave = 0;
  error5xx = 0;
  rand: () => number = Math.random;

  list(): ServerPunch[] {
    return this.punches.map((p) => ({ type: p.type as PunchType, time: '12:00', date: todayIso() }));
  }

  async send(e: OutboxEntry): Promise<unknown> {
    const type = String(e.payload?.type);
    const key = String(e.payload?.idempotency_key);
    if (this.rand() < this.error5xx) throw new ApiException('Servidor no disponible', 503);
    const replay = this.punches.find((p) => p.key === key);
    if (replay) return { ok: true, replayed: true };
    const expected = PUNCH_LADDER[this.punches.length] ?? null;
    if (expected === null) {
      this.rejected.push(`${type}: jornada completa`);
      throw new ApiException('La jornada ya esta completa para hoy.', 409, 'JORNADA_COMPLETA');
    }
    if (type !== expected) {
      this.rejected.push(`${type}: esperaba ${expected}`);
      throw new ApiException(`La siguiente marcacion permitida es ${expected}.`, 409, 'MARCACION_FUERA_DE_SECUENCIA', { expected_type: expected });
    }
    this.punches.push({ type, key });
    if (this.rand() < this.lostAfterSave) throw new ApiException('Sin conexión con el servidor'); // guardó, pero la respuesta se perdió
    return { ok: true };
  }
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

afterEach(() => vi.restoreAllMocks());

async function simulateDay(seed: number) {
  await db.outbox.clear();
  const rand = seeded(seed);
  // Cada jornada empieza hoy a las 8:00 (como máximo dura unos minutos simulados).
  const morning = new Date();
  morning.setHours(8, 0, 0, 0);
  let clock = morning.getTime();
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  const server = new LadderServer();
  server.rand = rand;
  server.lostAfterSave = 0.25;
  server.error5xx = 0.2;
  const syncer = new OutboxSyncer(server, () => USER);

  // Lista del servidor en pantalla: foto tomada al SALIR la consulta, aplicada al llegar.
  let shown: { list: ServerPunch[]; requestedAt: number } | null = null;
  const inFlight: { list: ServerPunch[]; requestedAt: number; arrivesAt: number }[] = [];
  const offered: string[] = [];

  for (let step = 0; step < 400; step++) {
    clock += 300 + Math.floor(rand() * 3000);
    // Llegan las consultas cuyo tiempo ya pasó (pueden llegar en desorden).
    for (const f of [...inFlight]) {
      if (f.arrivesAt <= clock) {
        if (!shown || f.requestedAt >= shown.requestedAt) shown = { list: f.list, requestedAt: f.requestedAt };
        inFlight.splice(inFlight.indexOf(f), 1);
      }
    }
    const entries = await db.outbox.where('userId').equals(USER).sortBy('id');
    const marks = mergeMarks(shown?.list ?? [], entries, todayIso(), shown ? shown.requestedAt : 0);
    const next = nextPunch(new Set(marks.keys()));
    const r = rand();
    if (r < 0.35 && next) {
      // La persona toca el botón que la app le ofrece.
      offered.push(next);
      await outboxDao.enqueue(
        OutboxRequests.attendancePunch({ type: next, userName: 'U', at: new Date(clock), gpsQuality: 'sin_gps', clientUuid: `uuid-${seed}-${step}` }),
        USER,
      );
    } else if (r < 0.7) {
      await outboxDao.makeDueNow(USER);
      await syncer.drain();
    } else {
      // Sale una consulta de la lista (al volver de la cámara, al enfocar…), llega cuando llegue.
      inFlight.push({ list: server.list(), requestedAt: clock, arrivesAt: clock + Math.floor(rand() * 15_000) });
    }
    if (server.punches.length === 4 && !(await db.outbox.where('status').anyOf('pendiente', 'enviando').count())) break;
  }
  // Al final hay señal: se vacía la cola.
  for (let i = 0; i < 20; i++) {
    server.error5xx = 0;
    server.lostAfterSave = 0;
    await outboxDao.makeDueNow(USER);
    await syncer.drain();
  }
  const failed = await db.outbox.where('status').equals('fallida').toArray();
  return { server, failed, offered };
}

describe('estrés de marcación (servidor lento, respuestas perdidas, listas tardías)', () => {
  it('300 jornadas: el servidor nunca rechaza, no hay pasos repetidos ni operaciones fallidas', async () => {
    const problems: string[] = [];
    let complete = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const { server, failed, offered } = await simulateDay(seed);
      if (server.rejected.length) problems.push(`jornada ${seed}: rechazos ${server.rejected.join(' | ')} (ofrecidos: ${offered.join(',')})`);
      if (failed.length) problems.push(`jornada ${seed}: ${failed.length} fallida(s): ${failed.map((f) => f.lastError).join(' | ')}`);
      const types = server.punches.map((p) => p.type);
      if (new Set(types).size !== types.length) problems.push(`jornada ${seed}: pasos repetidos ${types.join(',')}`);
      if (types.join(',') === PUNCH_LADDER.join(',')) complete++;
    }
    expect(problems.slice(0, 5)).toEqual([]);
    expect(complete).toBeGreaterThan(250);
  }, 120_000);
});
