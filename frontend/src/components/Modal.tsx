import { ReactNode, useEffect, useRef } from 'react';
import { useText } from '../i18n';
import { commonText } from '../i18n/common';

// A modal <dialog>: traps focus, closes on Escape, and labels itself with its title for screen readers
export const Modal = ({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) => {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const titleId = `modal-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return (
    <dialog ref={dialog} onClose={onClose} aria-labelledby={titleId}
      className={`w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} rounded-lg p-6 shadow-xl backdrop:bg-slate-900/50`}>
      <h2 id={titleId} className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  );
};

// The patient's private link, with a copy button
export const CopyLink = ({ url }: { url: string }) => {
  const t = useText(commonText);
  return (
  <div className="flex gap-2">
    <input readOnly value={url} aria-label={t.privateLink} onFocus={(e) => e.target.select()}
      className="min-w-0 flex-1 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs" />
    <button type="button" className="shrink-0 rounded-md px-3 py-2 text-sm font-medium text-teal-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50"
      onClick={() => navigator.clipboard?.writeText(url)}>
      {t.copy}
    </button>
  </div>
  );
};
