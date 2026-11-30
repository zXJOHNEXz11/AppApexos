import { useMemo, useRef, useState } from 'react';
import { useFeedback } from '../../components/feedback';
import { Icon } from '../../components/Icon';
import { PhotoButton, SignaturePad } from '../../components/media';
import { InfoBox, PrimaryButton } from '../../components/ui';
import { readLocation } from '../../services/location';
import { signatureFromCanvas, type PreparedPhoto } from '../../services/media';
import { blobToBase64 } from '../../sync/sender';
import {
  criticalFailures, FUEL_LEVELS, initialAnswers, needsEvidence, PREOP_ANSWERS, preopPayload, preopProblem, submitPreop,
  type PreopAnswer, type PreopChecklist, type PreopTemplate,
} from './preop';

/**
 * Checklist preoperacional del conductor, a pantalla completa (no se cierra tocando afuera:
 * son 21 respuestas). Al enviarlo, el servidor aprueba (la ruta queda autorizada) o bloquea
 * la ruta por una falla crítica.
 */
export function PreopScreen({
  checklist,
  template,
  defaultMileage,
  onClose,
  onDone,
}: {
  checklist: PreopChecklist;
  template: PreopTemplate;
  defaultMileage: string;
  onClose: () => void;
  onDone: (r: { routeAuthorized: boolean; status: string }) => void;
}) {
  const { toast, confirm } = useFeedback();
  const [answers, setAnswers] = useState<Record<string, PreopAnswer>>(() => initialAnswers(template));
  const [photos, setPhotos] = useState<Record<string, PreparedPhoto | null>>({});
  const [mileage, setMileage] = useState(defaultMileage.replace(/[.,]\d*$/, ''));
  const [fuel, setFuel] = useState('');
  const [notes, setNotes] = useState('');
  const [signed, setSigned] = useState(false);
  const [busy, setBusy] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const bySection = useMemo(
    () => template.sections.map((s) => ({ section: s, items: template.items.filter((i) => i.section === s) })).filter((g) => g.items.length),
    [template],
  );
  const failures = template.items.filter((i) => answers[i.itemKey]?.answer === 'no_cumple').length;

  const setAnswer = (key: string, patch: Partial<PreopAnswer>) =>
    setAnswers((cur) => ({ ...cur, [key]: { ...cur[key], ...patch } }));

  const setPhoto = async (key: string, p: PreparedPhoto | null) => {
    setPhotos((cur) => ({ ...cur, [key]: p }));
    setAnswer(key, { evidence: p ? { dataUrl: `data:${p.mime};base64,${await blobToBase64(p.blob)}`, name: p.name, mime: p.mime, size: p.size } : null });
  };

  const send = async () => {
    const problem = preopProblem({ template, answers, mileage, fuel, hasSignature: signed });
    if (problem) {
      toast(problem, 'bad');
      return;
    }
    const critical = criticalFailures(template, answers);
    if (critical.length) {
      const ok = await confirm({
        title: 'La ruta quedará bloqueada',
        message: `Marcaste "No cumple" en ${critical.length} punto(s) crítico(s):\n${critical.map((c) => `• ${c.label}`).join('\n')}\n\nAl enviar, la ruta se bloquea y tu supervisor debe revisarla antes de que puedas iniciar.`,
        confirm: 'Enviar',
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const reading = await readLocation();
      const sig = canvasRef.current ? await signatureFromCanvas(canvasRef.current) : null;
      const result = await submitPreop(
        checklist.id,
        preopPayload({
          template,
          answers,
          mileage,
          fuel,
          signatureDataUrl: sig ? `data:${sig.mime};base64,${await blobToBase64(sig.blob)}` : '',
          observations: notes,
          lat: reading.fix?.latitude ?? null,
          lng: reading.fix?.longitude ?? null,
        }),
      );
      onDone(result);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'No fue posible enviar el checklist. Revisa la conexión e intenta de nuevo.', 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg" role="dialog" aria-modal="true" aria-label="Checklist preoperacional">
      <div className="safe-top flex items-center gap-2 border-b border-line bg-surface px-3 py-2.5">
        <button type="button" aria-label="Cerrar" onClick={() => void (async () => {
          if (await confirm({ title: 'Salir del checklist', message: 'Lo que respondiste no se guarda. Sin checklist aprobado no puedes iniciar la jornada.', confirm: 'Salir', danger: true })) onClose();
        })()} className="flex h-10 w-10 items-center justify-center text-muted">
          <Icon name="x" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-extrabold">Checklist preoperacional</p>
          <p className="truncate text-[12px] text-muted">Vehículo {checklist.plate || 'asignado'} · obligatorio antes de iniciar</p>
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <InfoBox tone="info" icon="info">
          Revisa el vehículo antes de salir. Marca <b>No cumple</b> solo lo que encuentres mal: describe la novedad y, en los puntos críticos, toma la foto.
          Una falla crítica bloquea la ruta hasta que tu supervisor la revise.
        </InfoBox>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold text-muted">Kilometraje inicial</span>
            <div className="relative">
              <input className="field pr-10" inputMode="numeric" placeholder="Ej: 128430" value={mileage} onChange={(e) => setMileage(e.target.value.replace(/[^\d]/g, ''))} />
              <span className="absolute top-3.5 right-3 text-[13px] text-muted">km</span>
            </div>
          </label>
          <label className="block">
            <span className="mb-1 block text-[13px] font-semibold text-muted">Combustible</span>
            <select className="field" value={fuel} onChange={(e) => setFuel(e.target.value)}>
              <option value="">Selecciona…</option>
              {FUEL_LEVELS.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </label>
        </div>

        {bySection.map(({ section, items }) => (
          <section key={section} className="space-y-2">
            <p className="text-[11px] font-bold tracking-wider text-teal uppercase">{section}</p>
            {items.map((item) => {
              const a = answers[item.itemKey];
              return (
                <div key={item.itemKey} className={`panel p-3 ${a.answer === 'no_cumple' ? 'border-bad/60!' : ''}`}>
                  <p className="text-[14px] font-semibold">
                    {item.label}
                    {item.blocksRoute && <span className="ml-1.5 rounded bg-bad/15 px-1.5 py-0.5 text-[10.5px] font-bold text-bad">CRÍTICO</span>}
                  </p>
                  <div className="mt-2 grid grid-cols-3 gap-1.5">
                    {PREOP_ANSWERS.map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        onClick={() => setAnswer(item.itemKey, { answer: o.value })}
                        className={`min-h-10 rounded-[10px] text-[13px] font-bold ${a.answer === o.value ? (o.value === 'no_cumple' ? 'bg-bad text-white' : 'bg-teal-solid text-white') : 'bg-surface-alt text-muted'}`}
                      >
                        {o.label}
                      </button>
                    ))}
                  </div>
                  {a.answer === 'no_cumple' && (
                    <div className="mt-2.5 space-y-2">
                      <textarea className="field resize-none" rows={2} placeholder="Describe la novedad y la acción tomada" value={a.observations} onChange={(e) => setAnswer(item.itemKey, { observations: e.target.value })} aria-label={`Novedad: ${item.label}`} />
                      {needsEvidence(item) && (
                        <PhotoButton purpose="preop" label="Foto de la novedad (obligatoria)" value={photos[item.itemKey] ?? null} onChange={(p) => void setPhoto(item.itemKey, p)} tone="red" />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}

        <label className="block">
          <span className="mb-1 block text-[13px] font-semibold text-muted">Observaciones generales (opcional)</span>
          <textarea className="field resize-none" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>

        <div className="space-y-1.5">
          <p className="text-[13px] font-semibold">Declaración responsable</p>
          <p className="text-[12.5px] text-muted">Con mi firma declaro que hice esta inspección y que no estoy bajo efectos de alcohol o sustancias.</p>
          <SignaturePad canvasRef={canvasRef} onChange={setSigned} />
        </div>
      </div>

      <div className="border-t border-line bg-surface px-4 pt-3" style={{ paddingBottom: 'calc(var(--safe-bottom, 0px) + 12px)' }}>
        <PrimaryButton icon="check" busy={busy} onClick={() => void send()}>
          {failures ? `Enviar checklist (${failures} novedad${failures > 1 ? 'es' : ''})` : 'Enviar checklist'}
        </PrimaryButton>
      </div>
    </div>
  );
}
