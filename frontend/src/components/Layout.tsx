import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Button } from './ui';
import { IS_DEMO } from '../api/demo';
import { useText } from '../i18n';
import { LanguageSwitch } from './LanguageSwitch';
import { commonText } from '../i18n/common';

// Shell for signed-in pages
const NAV: { to: string; key: keyof typeof commonText.en.nav; adminOnly?: boolean }[] = [
  { to: '/', key: 'callbacks' },
  { to: '/waitlist', key: 'waitlist' },
  { to: '/analytics', key: 'analytics' },
  { to: '/staff', key: 'staff', adminOnly: true },
  { to: '/audit-log', key: 'auditLog', adminOnly: true },
  { to: '/settings', key: 'settings' },
];

export const Layout = () => {
  const { clinic, user, isAdmin, signOut } = useSession();
  const t = useText(commonText);
  return (
    <div className="min-h-screen">
      {IS_DEMO && (
        <div role="note" className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-950">
          {t.demoBanner}
        </div>
      )}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold text-teal-800">{t.brand}</span>
          {/* Phones: its own full-width row that wraps, so wide system fonts (Android, Linux) never push the page sideways */}
          <nav className="order-last flex w-full flex-wrap gap-1 sm:order-none sm:w-auto">
            {NAV.filter((item) => isAdmin || !item.adminOnly).map((item) => (
              <NavLink key={item.to} to={item.to} end
                className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-teal-50 text-teal-900' : 'text-slate-600 hover:bg-slate-100'}`}>
                {t.nav[item.key]}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-right text-sm leading-tight text-slate-600 sm:block">
              <span className="block font-medium text-slate-800">{user?.name}</span>
              <span className="block text-xs">{clinic?.name}</span>
            </span>
            <LanguageSwitch />
            <Button variant="secondary" onClick={() => signOut('manual')}>{t.logOut}</Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
};
