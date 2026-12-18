import { useCallback, useEffect, useState } from 'react';
import { useFeedback } from '../../components/feedback';
import { Icon } from '../../components/Icon';
import { OutlineButton, Panel, PrimaryButton } from '../../components/ui';
import {
  currentSubscription, disablePush, enablePush, fetchPushStatus, isIos, pushSupport, sendPushTest,
} from '../../core/push';

/** Tarjeta "Recordatorios": activar o desactivar los avisos push en ESTE celular y probarlos. */
export function PushReminders() {
  const { toast } = useFeedback();
  const [on, setOn] = useState(false);
  const [serverOn, setServerOn] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const support = pushSupport();
  const standalone = window.matchMedia('(display-mode: standalone)').matches;
  const needsInstall = isIos() && !standalone;

  const refresh = useCallback(async () => {
    try {
      setOn((await currentSubscription()) != null);
      setServerOn((await fetchPushStatus()).enabled);
    } catch {
      setServerOn(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'ok');
    } catch (e) {
      toast(e instanceof Error ? e.message : 'No se pudo completar', 'bad');
    } finally {
      setBusy(false);
      void refresh();
    }
  };

  let note: string | null = null;
  if (needsInstall) note = 'En iPhone, instala APEXOS en la pantalla de inicio (Compartir → Añadir a pantalla de inicio) y ábrela desde ahí para activar los recordatorios.';
  else if (support === 'sin_soporte') note = 'Este navegador no admite notificaciones. Prueba con Chrome (Android) o instala la app.';
  else if (support === 'bloqueado') note = 'Bloqueaste las notificaciones de APEXOS. Actívalas en los ajustes del navegador y vuelve aquí.';
  else if (serverOn === false) note = 'Los recordatorios aún no están habilitados en el servidor.';

  return (
    <Panel>
      <div className="flex items-center gap-3">
        <Icon name="bell" className={on ? 'text-teal' : 'text-muted'} />
        <div className="min-w-0 flex-1">
          <p className="font-bold">Recordatorios</p>
          <p className="text-sm text-muted">{on ? 'Activados en este celular.' : 'Avisos de marcación, órdenes y checklist, aunque la app esté cerrada.'}</p>
        </div>
      </div>
      {note ? (
        <p className="mt-3 text-sm text-warn">{note}</p>
      ) : (
        <div className="mt-3 space-y-2">
          {on ? (
            <>
              <OutlineButton className="w-full" disabled={busy} onClick={() => void run(sendPushTest, 'Aviso de prueba enviado')}>Enviar aviso de prueba</OutlineButton>
              <OutlineButton className="w-full" tone="muted" disabled={busy} onClick={() => void run(disablePush, 'Recordatorios desactivados')}>Desactivar en este celular</OutlineButton>
            </>
          ) : (
            <PrimaryButton busy={busy} disabled={serverOn !== true} onClick={() => void run(enablePush, 'Recordatorios activados')}>Activar recordatorios</PrimaryButton>
          )}
        </div>
      )}
    </Panel>
  );
}
