import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Button } from './ui';
import { IS_DEMO } from '../api/demo';

// Shell for signed-in pages
const NAV = [
  { to: '/', label: 'Callbacks' },
  { to: '/waitlist', label: 'Waiting list' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/staff', label: 'Staff', adminOnly: true },
  { to: '/audit-log', label: 'Audit log', adminOnly: true },
  { to: '/settings', label: 'Settings' },
];

export const Layout = () => {
  const { clinic, user, isAdmin, signOut } = useSession();
  return (
    <div className="min-h-screen">
      {IS_DEMO && (
        <div role="note" className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-950">
          Demo: everything here is fictional, nothing is really sent, and your copy is deleted after 24 hours.
        </div>
      )}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold text-teal-800">Clinic Notify</span>
          {/* Phones: its own full-width row that wraps, so wide system fonts (Android, Linux) never push the page sideways */}
          <nav className="order-last flex w-full flex-wrap gap-1 sm:order-none sm:w-auto">
            {NAV.filter((item) => isAdmin || !item.adminOnly).map((item) => (
              <NavLink key={item.to} to={item.to} end
                className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-teal-50 text-teal-900' : 'text-slate-600 hover:bg-slate-100'}`}>
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-right text-sm leading-tight text-slate-600 sm:block">
              <span className="block font-medium text-slate-800">{user?.name}</span>
              <span className="block text-xs">{clinic?.name}</span>
            </span>
            <Button variant="secondary" onClick={() => signOut('manual')}>Log out</Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
};
