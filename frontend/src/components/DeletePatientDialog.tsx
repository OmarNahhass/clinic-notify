import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { deletePatient } from '../api/admin';
import { toApiError } from '../api/client';
import { Notification } from '../api/notifications';
import { Alert, Button, TextField } from './ui';
import { useText } from '../i18n';
import { callbacksText } from '../i18n/callbacks';

// Deleting can't be undone, so the person has to type the order number of the patient they mean.
export const DeletePatientDialog = ({ item, onClose }: { item: Notification; onClose: () => void }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState('');
  const t = useText(callbacksText);

  useEffect(() => {
    dialog.current?.showModal(); // modal <dialog> traps focus and closes on Escape
  }, []);

  const remove = useMutation({
    mutationFn: () => deletePatient(item.patient.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      onClose();
    },
  });

  const matches = typed.trim() === item.test.ehrOrderId;

  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby="delete-patient-title"
      className="w-full max-w-md rounded-lg p-6 shadow-xl backdrop:bg-slate-900/50">
      <form className="space-y-4" onSubmit={(e) => {
        e.preventDefault();
        if (matches) remove.mutate();
      }}>
        <h2 id="delete-patient-title" className="text-lg font-semibold">{t.deleteTitle}</h2>
        <div className="space-y-2 text-sm text-slate-700">
          {t.deleteBody.map((line) => <p key={line}>{line}</p>)}
        </div>
        {remove.isError && <Alert>{t.notDeleted} {toApiError(remove.error).message}</Alert>}
        <TextField label={t.typeToConfirm(item.test.ehrOrderId)} name="confirm-order" autoComplete="off" autoFocus
          value={typed} onChange={(e) => setTyped(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>{t.keepPatient}</Button>
          <Button type="submit" variant="danger" disabled={!matches || remove.isPending}>
            {remove.isPending ? t.deleting : t.deletePatient}
          </Button>
        </div>
      </form>
    </dialog>
  );
};
