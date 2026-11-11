import { NavLink, Outlet } from 'react-router-dom';
import { useSession } from '../auth/session';
import { Button } from './ui';

// Shell for signed-in pages
const NAV = [
  { to: '/', label: 'Callbacks' },
  { to: '/analytics', label: 'Analytics' },
  { to: '/audit-log', label: 'Audit log' },
  { to: '/settings', label: 'Settings' },
];

export const Layout = () => {
  const { clinic, signOut } = useSession();
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold text-teal-800">Clinic Notify</span>
          <nav className="flex gap-1">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to} end
                className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm font-medium ${isActive ? 'bg-teal-50 text-teal-900' : 'text-slate-600 hover:bg-slate-100'}`}>
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden text-sm text-slate-600 sm:inline">{clinic?.name}</span>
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
