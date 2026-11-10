import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { deletePatient } from '../api/admin';
import { toApiError } from '../api/client';
import { Notification } from '../api/notifications';
import { Alert, Button, TextField } from './ui';

// Deleting can't be undone, so the person has to type the order number of the patient they mean.
export const DeletePatientDialog = ({ item, onClose }: { item: Notification; onClose: () => void }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState('');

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
        <h2 id="delete-patient-title" className="text-lg font-semibold">Delete this patient's data?</h2>
        <div className="space-y-2 text-sm text-slate-700">
          <p>This permanently removes their name, phone number and email, and cancels messages that haven't been sent. It can't be undone.</p>
          <p>Test and call history stay, without anything that identifies them. The deletion is recorded in the audit log.</p>
          <p>If your EHR sends a new order for this person later, they will be notified again.</p>
        </div>
        {remove.isError && <Alert>The patient wasn't deleted. {toApiError(remove.error).message}</Alert>}
        <TextField label={`Type the order number to confirm: ${item.test.ehrOrderId}`} name="confirm-order" autoComplete="off" autoFocus
          value={typed} onChange={(e) => setTyped(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Keep patient</Button>
          <Button type="submit" variant="danger" disabled={!matches || remove.isPending}>
            {remove.isPending ? 'Deleting…' : 'Delete patient'}
          </Button>
        </div>
      </form>
    </dialog>
  );
};
