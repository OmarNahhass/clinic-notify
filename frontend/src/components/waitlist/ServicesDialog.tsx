import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../../api/client';
import { createService, updateService, WaitlistService } from '../../api/waitlist';
import { useText } from '../../i18n';
import { commonText } from '../../i18n/common';
import { waitlistText } from '../../i18n/waitlist';
import { Modal } from '../Modal';
import { Alert, Button, TextField } from '../ui';

// Admins: what patients can wait for, and how many the clinic expects to see per week. The capacity is only
// used for estimates until there are 4 weeks of real history.

const ServiceRow = ({ service }: { service: WaitlistService }) => {
  const t = useText(waitlistText);
  const c = useText(commonText);
  const queryClient = useQueryClient();
  const [name, setName] = useState(service.name);
  const [capacity, setCapacity] = useState(service.weeklyCapacity?.toString() ?? '');
  const save = useMutation({
    mutationFn: (changes: Parameters<typeof updateService>[1]) => updateService(service.id, changes),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['waitlist'] }),
  });
  const dirty = name.trim() !== service.name || capacity !== (service.weeklyCapacity?.toString() ?? '');
  return (
    <li className="space-y-2 py-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
        <TextField label={t.name} value={name} onChange={(e) => setName(e.target.value)} />
        <TextField label={t.perWeek} type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
      </div>
      {save.isError && <Alert>{toApiError(save.error).message}</Alert>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!dirty || save.isPending}
          onClick={() => save.mutate({ name: name.trim(), weeklyCapacity: capacity ? Number(capacity) : null })}>{c.save}</Button>
        <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate({ active: !service.active })}>
          {service.active ? t.stopReferrals : t.takeAgain}
        </Button>
        {!service.active && <span className="text-xs text-slate-500">{t.notTaking}</span>}
      </div>
    </li>
  );
};

export const ServicesDialog = ({ services, onClose }: { services: WaitlistService[]; onClose: () => void }) => {
  const t = useText(waitlistText);
  const c = useText(commonText);
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');
  const add = useMutation({
    mutationFn: () => createService(name.trim(), capacity ? Number(capacity) : null),
    onSuccess: () => {
      setName('');
      setCapacity('');
      queryClient.invalidateQueries({ queryKey: ['waitlist'] });
    },
  });
  return (
    <Modal title={t.servicesTitle} onClose={onClose} wide>
      <p className="mb-2 text-sm text-slate-600">{t.servicesIntro}</p>
      <ul className="divide-y divide-slate-100">
        {services.map((s) => <ServiceRow key={s.id} service={s} />)}
      </ul>
      <form className="mt-4 space-y-2 border-t border-slate-200 pt-4" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate(); }}>
        <p className="text-sm font-semibold text-slate-800">{t.addAService}</p>
        <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
          <TextField label={t.name} placeholder={t.servicePlaceholder} value={name} onChange={(e) => setName(e.target.value)} />
          <TextField label={t.perWeek} type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </div>
        {add.isError && <Alert>{toApiError(add.error).message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="submit" disabled={!name.trim() || add.isPending}>{t.addService}</Button>
          <Button type="button" variant="secondary" onClick={onClose}>{c.close}</Button>
        </div>
      </form>
    </Modal>
  );
};
