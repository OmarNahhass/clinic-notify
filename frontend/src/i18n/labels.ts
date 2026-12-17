import { pick, type Dictionary } from '.';
import type { Language, Province } from '../api/auth';
import type { CallOutcome } from '../api/notifications';

// Names of fixed choices that appear on several screens

const en = {
  province: {
    AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
    NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
    QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
  } as Record<Province, string>,
  language: { en: 'English', fr: 'French (Français)' } as Record<Language, string>,
  ehr: { epic: 'Epic', cerner: 'Cerner / Oracle Health', none: 'None yet' },
  callOutcome: { reached: 'Reached', voicemail: 'Voicemail', no_answer: 'No answer', wrong_number: 'Wrong number', other: 'Other' } as Record<CallOutcome, string>,
};

const fr: typeof en = {
  province: {
    AB: 'Alberta', BC: 'Colombie-Britannique', MB: 'Manitoba', NB: 'Nouveau-Brunswick', NL: 'Terre-Neuve-et-Labrador',
    NS: 'Nouvelle-Écosse', NT: 'Territoires du Nord-Ouest', NU: 'Nunavut', ON: 'Ontario', PE: 'Île-du-Prince-Édouard',
    QC: 'Québec', SK: 'Saskatchewan', YT: 'Yukon',
  },
  language: { en: 'Anglais (English)', fr: 'Français' },
  ehr: { epic: 'Epic', cerner: 'Cerner / Oracle Health', none: 'Aucun pour l’instant' },
  callOutcome: { reached: 'Joint', voicemail: 'Boîte vocale', no_answer: 'Pas de réponse', wrong_number: 'Mauvais numéro', other: 'Autre' },
};

export const labelText: Dictionary<typeof en> = { en, fr };
export const labels = () => pick(labelText);
