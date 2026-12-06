import type { Estimate, Priority, TimelineEvent } from '../api/waitlist';

// Everything the patient's status page says, in English and French. Plain words: no jargon, no codes.

export type Lang = 'en' | 'fr';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const TEXT = {
  en: {
    title: 'Your place on the waiting list',
    switchLanguage: 'Français',
    invalidTitle: 'This link doesn\'t work',
    invalidBody: 'It may have been replaced by a newer one. Call the clinic and ask them to send you your current link.',
    loading: 'Loading…',
    priorityName: { A: 'urgent', B: 'very soon', C: 'soon', D: 'routine', E: 'elective' } as Record<Priority, string>,
    target: { A: '3 days', B: '10 days', C: '28 days', D: '3 months', E: '1 year' } as Record<Priority, string>,
    place: (n: number, of: number) => `You are #${n} of ${of}`,
    inGroup: (p: Priority, name: string) => `among patients with priority ${p} (${name})`,
    moreUrgent: (n: number) => `${plural(n, 'more urgent patient is', 'more urgent patients are')} also waiting. They are seen first.`,
    estimateLabel: 'Estimated wait',
    estimate: (e: Estimate | null) => {
      if (!e) return 'Not available yet';
      if (e.lowWeeks >= 104) return 'More than 2 years';
      if (e.highWeeks === 0) return 'This week';
      if (e.lowWeeks === e.highWeeks) return `About ${plural(e.highWeeks, 'week', 'weeks')}`;
      return `${e.lowWeeks === 0 ? 'Up to' : `${e.lowWeeks} to`} ${plural(e.highWeeks, 'week', 'weeks')}`;
    },
    estimateBasis: (e: Estimate | null) => !e
      ? 'The clinic doesn\'t have enough history yet to estimate honestly. We\'ll show one as soon as it does.'
      : e.basis === 'history' ? 'Based on how many patients the clinic actually saw in recent weeks.' : 'Based on how many patients the clinic plans to see each week.',
    waited: (days: number) => `You have waited ${plural(days, 'day', 'days')}.`,
    targetLine: (p: Priority, target: string) => `The provincial target for priority ${p} is ${target}.`,
    pastTarget: 'You are past the target for your priority. The clinic can see this; you don\'t need to call to tell them.',
    bookedTitle: 'Your appointment',
    bookedNote: 'If this time doesn\'t work for you, call the clinic.',
    seenTitle: 'You have been seen',
    seenBody: 'You\'re no longer on this waiting list.',
    removedTitle: 'You\'re no longer on this waiting list',
    removedBody: 'If you think this is a mistake, call the clinic.',
    stillNeedTitle: 'Do you still need this appointment?',
    stillNeedBody: 'Letting the clinic know keeps the list accurate for everyone.',
    stillNeed: 'Yes, I still need it',
    confirmed: 'Thank you. The clinic knows you still need it.',
    lastConfirmed: (when: string) => `Last confirmed ${when}.`,
    leave: 'I no longer need it',
    leaveConfirm: 'This takes you off the list for good, and everyone behind you moves up. Are you sure?',
    leaveYes: 'Yes, take me off the list',
    keep: 'Keep my place',
    howTitle: 'How the order works',
    how: [
      'Patients are seen by priority. Your doctor chose your priority when they referred you, based on how soon you need to be seen.',
      'Within a priority, the first referred is the first seen.',
      'If a more urgent patient is referred after you, they are seen first. That can make your estimate longer, and this page will tell you when it happens.',
      'The estimate is a range, not a promise. It updates as the clinic sees patients.',
    ],
    timelineTitle: 'What has happened',
    call: 'Questions? Call the clinic:',
    privacy: 'This page is only for you. It shows no name or contact details, and nothing about other patients except how many are waiting.',
    events: {
      joined: () => 'You joined the waiting list.',
      priority_changed: (d: any) => `Your priority changed from ${d.from} to ${d.to}${d.reason === 'clinical_update' ? ', based on new information from your care team' : d.reason === 'referral_corrected' ? ', to correct your referral' : ''}.`,
      estimate_changed: (d: any) => `Your estimate is now ${TEXT.en.estimate({ lowWeeks: d.low, highWeeks: d.high, basis: 'history' }).toLowerCase()}${
        d.reason === 'moved_up' ? ': patients ahead of you were seen or left the list.'
          : d.reason === 'more_urgent_patients' ? ': more urgent patients were referred and will be seen first.'
            : ': the clinic is seeing patients at a different pace.'}`,
      booked: (d: any, f: (iso: string) => string) => `Your appointment was booked for ${f(d.bookedFor)}.`,
      rebooked: (d: any, f: (iso: string) => string) => `Your appointment moved to ${f(d.bookedFor)}.`,
      seen: () => 'You were seen by the clinic.',
      removed: (d: any) => d.reason === 'patient_left' ? 'You left the waiting list.' : 'You were taken off the waiting list.',
      confirmed: () => 'You confirmed you still need the appointment.',
      link_sent: () => 'A new link was created.',
    } as Record<TimelineEvent['type'], (d: any, f: (iso: string) => string) => string>,
  },
  fr: {
    title: 'Votre place sur la liste d\'attente',
    switchLanguage: 'English',
    invalidTitle: 'Ce lien ne fonctionne pas',
    invalidBody: 'Il a peut-être été remplacé par un nouveau lien. Appelez la clinique pour qu\'on vous envoie votre lien actuel.',
    loading: 'Chargement…',
    priorityName: { A: 'urgente', B: 'très bientôt', C: 'bientôt', D: 'régulière', E: 'élective' } as Record<Priority, string>,
    target: { A: '3 jours', B: '10 jours', C: '28 jours', D: '3 mois', E: '1 an' } as Record<Priority, string>,
    place: (n: number, of: number) => `Vous êtes ${n === 1 ? '1er' : `${n}e`} sur ${of}`,
    inGroup: (p: Priority, name: string) => `parmi les patients de priorité ${p} (${name})`,
    moreUrgent: (n: number) => n === 1 ? '1 patient plus urgent attend aussi. Il passe en premier.' : `${n} patients plus urgents attendent aussi. Ils passent en premier.`,
    estimateLabel: 'Attente estimée',
    estimate: (e: Estimate | null) => {
      if (!e) return 'Pas encore disponible';
      if (e.lowWeeks >= 104) return 'Plus de 2 ans';
      if (e.highWeeks === 0) return 'Cette semaine';
      if (e.lowWeeks === e.highWeeks) return `Environ ${plural(e.highWeeks, 'semaine', 'semaines')}`;
      return `${e.lowWeeks === 0 ? 'Jusqu\'à' : `De ${e.lowWeeks} à`} ${plural(e.highWeeks, 'semaine', 'semaines')}`;
    },
    estimateBasis: (e: Estimate | null) => !e
      ? 'La clinique n\'a pas encore assez d\'historique pour faire une estimation honnête. Elle s\'affichera dès que possible.'
      : e.basis === 'history' ? 'Selon le nombre de patients que la clinique a réellement vus ces dernières semaines.' : 'Selon le nombre de patients que la clinique prévoit voir chaque semaine.',
    waited: (days: number) => `Vous attendez depuis ${plural(days, 'jour', 'jours')}.`,
    targetLine: (p: Priority, target: string) => `La cible provinciale pour la priorité ${p} est de ${target}.`,
    pastTarget: 'Vous avez dépassé la cible de votre priorité. La clinique le voit; vous n\'avez pas besoin d\'appeler pour le signaler.',
    bookedTitle: 'Votre rendez-vous',
    bookedNote: 'Si ce moment ne vous convient pas, appelez la clinique.',
    seenTitle: 'Vous avez été vu',
    seenBody: 'Vous n\'êtes plus sur cette liste d\'attente.',
    removedTitle: 'Vous n\'êtes plus sur cette liste d\'attente',
    removedBody: 'Si vous pensez que c\'est une erreur, appelez la clinique.',
    stillNeedTitle: 'Avez-vous toujours besoin de ce rendez-vous?',
    stillNeedBody: 'Le confirmer aide à garder la liste à jour pour tout le monde.',
    stillNeed: 'Oui, j\'en ai encore besoin',
    confirmed: 'Merci. La clinique sait que vous en avez encore besoin.',
    lastConfirmed: (when: string) => `Dernière confirmation : ${when}.`,
    leave: 'Je n\'en ai plus besoin',
    leaveConfirm: 'Vous serez retiré de la liste de façon définitive, et les patients après vous avanceront. Êtes-vous certain?',
    leaveYes: 'Oui, retirez-moi de la liste',
    keep: 'Garder ma place',
    howTitle: 'Comment l\'ordre est établi',
    how: [
      'Les patients sont vus selon leur priorité. Votre médecin l\'a choisie en vous dirigeant, selon le délai dans lequel vous devez être vu.',
      'Pour une même priorité, la première personne dirigée est la première vue.',
      'Si un patient plus urgent est dirigé après vous, il passe en premier. Votre estimation peut alors s\'allonger, et cette page vous le dira.',
      'L\'estimation est un intervalle, pas une promesse. Elle se met à jour à mesure que la clinique voit des patients.',
    ],
    timelineTitle: 'Ce qui s\'est passé',
    call: 'Des questions? Appelez la clinique :',
    privacy: 'Cette page est pour vous seulement. Elle n\'affiche ni nom ni coordonnées, et rien sur les autres patients sauf leur nombre.',
    events: {
      joined: () => 'Vous avez été inscrit sur la liste d\'attente.',
      priority_changed: (d: any) => `Votre priorité est passée de ${d.from} à ${d.to}${d.reason === 'clinical_update' ? ', selon de nouvelles informations de votre équipe soignante' : d.reason === 'referral_corrected' ? ', pour corriger votre demande' : ''}.`,
      estimate_changed: (d: any) => `Votre estimation est maintenant : ${TEXT.fr.estimate({ lowWeeks: d.low, highWeeks: d.high, basis: 'history' }).toLowerCase()}${
        d.reason === 'moved_up' ? '. Des patients avant vous ont été vus ou ont quitté la liste.'
          : d.reason === 'more_urgent_patients' ? '. Des patients plus urgents ont été dirigés et passeront en premier.'
            : '. La clinique voit des patients à un rythme différent.'}`,
      booked: (d: any, f: (iso: string) => string) => `Votre rendez-vous a été fixé au ${f(d.bookedFor)}.`,
      rebooked: (d: any, f: (iso: string) => string) => `Votre rendez-vous a été déplacé au ${f(d.bookedFor)}.`,
      seen: () => 'Vous avez été vu par la clinique.',
      removed: (d: any) => d.reason === 'patient_left' ? 'Vous avez quitté la liste d\'attente.' : 'Vous avez été retiré de la liste d\'attente.',
      confirmed: () => 'Vous avez confirmé avoir encore besoin du rendez-vous.',
      link_sent: () => 'Un nouveau lien a été créé.',
    } as Record<TimelineEvent['type'], (d: any, f: (iso: string) => string) => string>,
  },
};
