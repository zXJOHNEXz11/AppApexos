import { describe, expect, it } from 'vitest';
import { criticalFailures, initialAnswers, needsEvidence, preopPayload, preopProblem, type PreopTemplate } from './preop';

const template: PreopTemplate = {
  sections: ['Documental', 'Luces'],
  items: [
    { section: 'Documental', itemKey: 'soat_vigente', label: 'SOAT vigente', severity: 'critica', blocksRoute: true, evidenceRequired: false },
    { section: 'Documental', itemKey: 'tarjeta_propiedad', label: 'Tarjeta disponible', severity: 'media', blocksRoute: false, evidenceRequired: false },
    { section: 'Luces', itemKey: 'luces_freno', label: 'Luces de freno', severity: 'critica', blocksRoute: true, evidenceRequired: true },
  ],
};
const photo = { dataUrl: 'data:image/jpeg;base64,AAAA', name: 'f.jpg', mime: 'image/jpeg', size: 3 };
const base = { template, mileage: '128430', fuel: '1/2', hasSignature: true };

describe('checklist preoperacional', () => {
  it('arranca todo en "Cumple" y así está completo', () => {
    const answers = initialAnswers(template);
    expect(Object.values(answers).every((a) => a.answer === 'cumple')).toBe(true);
    expect(preopProblem({ ...base, answers })).toBeNull();
  });

  it('exige kilometraje entero, combustible y firma (como el servidor)', () => {
    const answers = initialAnswers(template);
    expect(preopProblem({ ...base, answers, mileage: '' })).toMatch(/kilometraje/);
    expect(preopProblem({ ...base, answers, mileage: '1234.5' })).toMatch(/kilometraje/);
    expect(preopProblem({ ...base, answers, fuel: '' })).toMatch(/combustible/);
    expect(preopProblem({ ...base, answers, hasSignature: false })).toMatch(/Firma/);
  });

  it('"No cumple" exige la novedad y, en los críticos, la foto', () => {
    const answers = initialAnswers(template);
    answers.luces_freno = { answer: 'no_cumple', observations: '', evidence: null };
    expect(preopProblem({ ...base, answers })).toMatch(/Describe la novedad de: Luces de freno/);
    answers.luces_freno.observations = 'Stop derecho fundido';
    expect(preopProblem({ ...base, answers })).toMatch(/Toma la foto/);
    answers.luces_freno.evidence = photo;
    expect(preopProblem({ ...base, answers })).toBeNull();
    // Un ítem no crítico solo exige la observación.
    answers.tarjeta_propiedad = { answer: 'no_cumple', observations: 'Se quedó en la oficina', evidence: null };
    expect(needsEvidence(template.items[1])).toBe(false);
    expect(preopProblem({ ...base, answers })).toBeNull();
  });

  it('avisa cuáles fallas bloquean la ruta', () => {
    const answers = initialAnswers(template);
    answers.tarjeta_propiedad.answer = 'no_cumple';
    expect(criticalFailures(template, answers)).toEqual([]);
    answers.soat_vigente.answer = 'no_cumple';
    expect(criticalFailures(template, answers).map((i) => i.itemKey)).toEqual(['soat_vigente']);
  });

  it('el envío lleva TODAS las respuestas con el formato de la API', () => {
    const answers = initialAnswers(template);
    answers.luces_freno = { answer: 'no_cumple', observations: '  Stop fundido ', evidence: photo };
    const p = preopPayload({ template, answers, mileage: ' 128430 ', fuel: '1/2', signatureDataUrl: 'data:image/png;base64,BBBB', observations: ' ok ', lat: 4.6, lng: null });
    expect(p.mileage_initial).toBe(128430);
    expect(p.fuel_level).toBe('1/2');
    expect(p.location_lat).toBe(4.6);
    expect('location_lng' in p).toBe(false);
    expect(p.observations).toBe('ok');
    expect(p.answers).toHaveLength(template.items.length);
    expect(p.answers[0]).toEqual({ item_key: 'soat_vigente', answer: 'cumple', observations: '', evidence: [] });
    expect(p.answers[2]).toEqual({
      item_key: 'luces_freno',
      answer: 'no_cumple',
      observations: 'Stop fundido',
      evidence: [{ evidence_type: 'photo', file_name: 'f.jpg', base64_data: photo.dataUrl, mime_type: 'image/jpeg', file_size: 3 }],
    });
  });
});
