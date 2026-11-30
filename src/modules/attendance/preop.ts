import { Api } from '../../config/endpoints';
import { asBool, asInt, asIntOrNull, asMap, asMapList, asString } from '../../core/json';
import { api } from '../../services/apiClient';

/**
 * Checklist preoperacional del conductor (PESV, Resolución 20223040040595 de 2022).
 * Contrato de la API (apps/api hr/service.js, `PREOP_TEMPLATE` y `submitPreoperationalChecklist`):
 * - Lo crea el servidor cuando un conductor con malla de vehículo intenta marcar la entrada.
 * - Respuesta por ítem: cumple / no_cumple / no_aplica. "no_cumple" exige observación y, si
 *   el ítem bloquea la ruta o exige evidencia, una foto.
 * - Una falla crítica deja la ruta BLOQUEADA hasta que un supervisor la revise.
 */
export type PreopAnswerValue = 'cumple' | 'no_cumple' | 'no_aplica';

export interface PreopItem {
  section: string;
  itemKey: string;
  label: string;
  severity: string;
  blocksRoute: boolean;
  evidenceRequired: boolean;
}

export interface PreopChecklist {
  id: number;
  routeId: number | null;
  plate: string;
  status: string;
}

export interface PreopTemplate {
  sections: string[];
  items: PreopItem[];
}

export interface PreopAnswer {
  answer: PreopAnswerValue;
  observations: string;
  /** Foto como data URL (`data:image/jpeg;base64,...`). */
  evidence: { dataUrl: string; name: string; mime: string; size: number } | null;
}

export const PREOP_ANSWERS: { value: PreopAnswerValue; label: string }[] = [
  { value: 'cumple', label: 'Cumple' },
  { value: 'no_cumple', label: 'No cumple' },
  { value: 'no_aplica', label: 'No aplica' },
];

export const FUEL_LEVELS = ['Lleno', '3/4', '1/2', '1/4', 'Reserva'];

function parseChecklist(m: Record<string, unknown>): PreopChecklist {
  return { id: asInt(m.id), routeId: asIntOrNull(m.route_id), plate: asString(m.plate), status: asString(m.checklist_status) };
}

function parseTemplate(m: Record<string, unknown>): PreopTemplate {
  const items = asMapList(m.items).map<PreopItem>((i) => ({
    section: asString(i.section, 'General'),
    itemKey: asString(i.item_key),
    label: asString(i.label),
    severity: asString(i.severity),
    blocksRoute: asBool(i.blocks_route),
    evidenceRequired: asBool(i.evidence_required),
  })).filter((i) => i.itemKey);
  const sections = Array.isArray(m.sections) ? (m.sections as unknown[]).map(String) : [...new Set(items.map((i) => i.section))];
  return { sections, items };
}

/** Checklist pendiente/en proceso/bloqueado del conductor para la malla, con su plantilla. */
export async function fetchActivePreop(routeId: number | null): Promise<{ checklist: PreopChecklist | null; template: PreopTemplate }> {
  const res = asMap(await api.get(Api.hrPreopActive, routeId ? { route_id: String(routeId) } : undefined));
  const c = asMap(res.checklist);
  return { checklist: c.id ? parseChecklist(c) : null, template: parseTemplate(asMap(res.template)) };
}

/** Respuestas iniciales: todo "Cumple", igual que la web de APEXOS; el conductor cambia lo que no cumpla. */
export function initialAnswers(template: PreopTemplate): Record<string, PreopAnswer> {
  return Object.fromEntries(template.items.map((i) => [i.itemKey, { answer: 'cumple', observations: '', evidence: null } as PreopAnswer]));
}

/** El ítem obliga foto cuando no cumple: los que bloquean la ruta o exigen evidencia. */
export const needsEvidence = (item: PreopItem) => item.blocksRoute || item.evidenceRequired;

/** Primer problema que impide enviar, o null si está completo (mismas reglas que el servidor y la web). */
export function preopProblem(p: {
  template: PreopTemplate;
  answers: Record<string, PreopAnswer>;
  mileage: string;
  fuel: string;
  hasSignature: boolean;
}): string | null {
  if (!/^\d{1,7}$/.test(p.mileage.trim())) return 'Escribe el kilometraje inicial del vehículo (número entero, como marca el odómetro).';
  if (!p.fuel) return 'Selecciona el nivel de combustible.';
  for (const item of p.template.items) {
    const a = p.answers[item.itemKey];
    if (!a) return `Responde: ${item.label}`;
    if (a.answer === 'no_cumple' && !a.observations.trim()) return `Describe la novedad de: ${item.label}`;
    if (a.answer === 'no_cumple' && needsEvidence(item) && !a.evidence) return `Toma la foto de la novedad: ${item.label}`;
  }
  if (!p.hasSignature) return 'Firma la declaración responsable para enviar el checklist.';
  return null;
}

/** Ítems que el conductor marcó "No cumple" y bloquean la ruta (para avisar antes de enviar). */
export function criticalFailures(template: PreopTemplate, answers: Record<string, PreopAnswer>): PreopItem[] {
  return template.items.filter((i) => answers[i.itemKey]?.answer === 'no_cumple' && (i.blocksRoute || i.severity === 'critica'));
}

export function preopPayload(p: {
  template: PreopTemplate;
  answers: Record<string, PreopAnswer>;
  mileage: string;
  fuel: string;
  signatureDataUrl: string;
  observations: string;
  lat: number | null;
  lng: number | null;
}) {
  return {
    mileage_initial: Number(p.mileage.trim()),
    fuel_level: p.fuel,
    ...(p.lat !== null ? { location_lat: p.lat } : {}),
    ...(p.lng !== null ? { location_lng: p.lng } : {}),
    digital_signature: p.signatureDataUrl,
    observations: p.observations.trim(),
    answers: p.template.items.map((item) => {
      const a = p.answers[item.itemKey];
      return {
        item_key: item.itemKey,
        answer: a?.answer ?? 'cumple',
        observations: a?.observations.trim() ?? '',
        evidence: a?.evidence
          ? [{ evidence_type: 'photo', file_name: a.evidence.name, base64_data: a.evidence.dataUrl, mime_type: a.evidence.mime, file_size: a.evidence.size }]
          : [],
      };
    }),
  };
}

export async function submitPreop(id: number, payload: ReturnType<typeof preopPayload>): Promise<{ routeAuthorized: boolean; status: string }> {
  const res = asMap(await api.post(Api.hrPreopSubmit(id), payload));
  return { routeAuthorized: res.route_authorized === true, status: asString(res.status) };
}
