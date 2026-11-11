import { useState } from 'react';
import { Alert, Button } from './ui';

// The only time an API key is ever visible: the server stores just its hash
export const ApiKeyReveal = ({ apiKey, replaced = false }: { apiKey: string; replaced?: boolean }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-4">
      <Alert tone="warning">
        This is the only time the key is shown. Store it somewhere safe, like a password manager.
        {replaced ? ' Your previous key has stopped working: update your EHR integration now.' : ' If it\'s lost, you can replace it in Settings.'}
      </Alert>
      <p className="text-sm text-slate-600">Your EHR integration uses this key to send lab orders to Clinic Notify.</p>
      <div className="flex items-center gap-2">
        <code className="block flex-1 select-all break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-sm">{apiKey}</code>
        <Button variant="secondary" onClick={() => {
          navigator.clipboard?.writeText(apiKey).then(() => setCopied(true), () => {});
        }}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
    </div>
  );
};
