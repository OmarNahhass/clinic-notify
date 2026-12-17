import { useState } from 'react';
import { Alert, Button } from './ui';
import { useText } from '../i18n';
import { authText } from '../i18n/auth';
import { commonText } from '../i18n/common';

// The only time an API key is ever visible: the server stores just its hash
export const ApiKeyReveal = ({ apiKey, replaced = false }: { apiKey: string; replaced?: boolean }) => {
  const [copied, setCopied] = useState(false);
  const t = useText(authText);
  const c = useText(commonText);
  return (
    <div className="space-y-4">
      <Alert tone="warning">
        {t.keyOnce}
        {replaced ? t.keyReplaced : t.keyLost}
      </Alert>
      <p className="text-sm text-slate-600">{t.keyUse}</p>
      <div className="flex items-center gap-2">
        <code className="block flex-1 select-all break-all rounded-md bg-slate-100 px-3 py-2 font-mono text-sm">{apiKey}</code>
        <Button variant="secondary" onClick={() => {
          navigator.clipboard?.writeText(apiKey).then(() => setCopied(true), () => {});
        }}>
          {copied ? c.copied : c.copy}
        </Button>
      </div>
    </div>
  );
};
