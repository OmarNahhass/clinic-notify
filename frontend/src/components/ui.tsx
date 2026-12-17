import { ButtonHTMLAttributes, forwardRef, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, useId } from 'react';
import { LanguageSwitch } from './LanguageSwitch';

// Small shared building blocks so every screen looks and behaves the same

export const Button = ({ className = '', variant = 'primary', ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) => {
  const styles = {
    primary: 'bg-teal-700 text-white hover:bg-teal-800 disabled:bg-teal-700/60',
    secondary: 'bg-white text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 disabled:text-slate-400 disabled:hover:bg-white',
    danger: 'bg-red-700 text-white hover:bg-red-800 disabled:bg-red-700/60',
  }[variant];
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed ${styles} ${className}`}
      {...props}
    />
  );
};

interface FieldProps {
  label: string;
  error?: string;
  hint?: ReactNode;
}

const fieldClass = (error?: string) =>
  `mt-1 block w-full rounded-md border px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-700 ${
    error ? 'border-red-500' : 'border-slate-300'
  }`;

export const TextField = forwardRef<HTMLInputElement, FieldProps & InputHTMLAttributes<HTMLInputElement>>(
  ({ label, error, hint, id, ...props }, ref) => {
    const generatedId = useId(); // so the label is always tied to its input, even without a name
    const inputId = id ?? props.name ?? generatedId;
    return (
      <div>
        <label htmlFor={inputId} className="block text-sm font-medium text-slate-700">{label}</label>
        <input ref={ref} id={inputId} aria-invalid={!!error} aria-describedby={error ? `${inputId}-error` : undefined}
          className={fieldClass(error)} {...props} />
        {hint && !error && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        {error && <p id={`${inputId}-error`} className="mt-1 text-xs text-red-700">{error}</p>}
      </div>
    );
  }
);

export const SelectField = forwardRef<HTMLSelectElement, FieldProps & SelectHTMLAttributes<HTMLSelectElement>>(
  ({ label, error, hint, id, children, ...props }, ref) => {
    const generatedId = useId();
    const selectId = id ?? props.name ?? generatedId;
    return (
      <div>
        <label htmlFor={selectId} className="block text-sm font-medium text-slate-700">{label}</label>
        <select ref={ref} id={selectId} aria-invalid={!!error} className={fieldClass(error)} {...props}>{children}</select>
        {hint && !error && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
        {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
      </div>
    );
  }
);

export const Alert = ({ tone = 'error', children }: { tone?: 'error' | 'info' | 'warning'; children: ReactNode }) => {
  const styles = {
    error: 'bg-red-50 text-red-800 ring-red-200',
    info: 'bg-sky-50 text-sky-900 ring-sky-200',
    warning: 'bg-amber-50 text-amber-900 ring-amber-200',
  }[tone];
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`rounded-md p-3 text-sm ring-1 ring-inset ${styles}`}>{children}</div>;
};

// Centered card used by the signed-out screens
export const AuthCard = ({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) => (
  <div className="flex min-h-screen items-center justify-center px-4 py-12">
    <div className="w-full max-w-md">
      <div className="mb-6 flex items-center justify-between">
        <p className="text-lg font-semibold text-teal-800">Clinic Notify</p>
        <LanguageSwitch />
      </div>
      <div className="rounded-lg bg-white p-6 shadow-sm ring-1 ring-slate-200 sm:p-8">
        <h1 className="mb-6 text-xl font-semibold">{title}</h1>
        {children}
      </div>
      {footer && <div className="mt-4 text-center text-sm text-slate-600">{footer}</div>}
    </div>
  </div>
);
