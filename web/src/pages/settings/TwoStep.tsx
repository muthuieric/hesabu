import { FormEvent, useState } from 'react';
import { Badge, Dialog, Problem, Text } from '../../components/ui';
import { api, saveBlob, useGet, useSend } from '../../lib/api';
const CODE = { inputMode: 'text', autoComplete: 'one-time-code', required: true, maxLength: 30, spellCheck: false };
/** Setting up two-step sign-in, in three small steps. */
export function MfaSetup({ done }: { done?: () => void }) {
  const [password, setPassword] = useState(''),
    [code, setCode] = useState(''),
    [codes, setCodes] = useState<string[] | null>(null);
  const start = useSend<void, { secret: string; qr: string }>(() => api('POST', '/auth/mfa/start', { password }));
  const confirm = useSend(async () => {
    const r = await api('POST', '/auth/mfa/confirm', { code });
    setCodes(r.codes);
    return r;
  });
  const submit = (go: () => void) => (e: FormEvent) => {
    e.preventDefault();
    go();
  };
  if (codes) return <Codes codes={codes} done={done} />;
  if (!start.data)
    return (
      <form onSubmit={submit(() => start.mutate())}>
        <p>
          You need an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator or Authy. It works without a
          signal.
        </p>
        <Text label="Your password" type="password" value={password} set={setPassword} required autoComplete="current-password" />
        <Problem error={start.error} />
        <button className="primary" disabled={start.isPending}>
          Set up two-step sign-in
        </button>
      </form>
    );
  return (
    <form onSubmit={submit(() => confirm.mutate(undefined))}>
      <div className="mfa-scan">
        <img src={start.data.qr} width={200} height={200} alt="Code to scan with your authenticator app" />
        <div>
          <p>Scan this with your authenticator app.</p>
          <p className="muted">On this phone already? Copy this key into the app instead:</p>
          <code>{start.data.secret.match(/.{4}/g)!.join(' ')}</code>
        </div>
      </div>
      <Text label="The 6 numbers the app shows" value={code} set={setCode} {...CODE} inputMode="numeric" />
      <Problem error={confirm.error} />
      <button className="primary" disabled={confirm.isPending}>
        Turn on
      </button>
    </form>
  );
}
function Codes({ codes, done }: { codes: string[]; done?: () => void }) {
  const [kept, setKept] = useState(false),
    text = `Hesabu recovery codes. Each one works once.\n\n${codes.join('\n')}\n`;
  const save = () => saveBlob(new Blob([text], { type: 'text/plain' }), 'hesabu-recovery-codes.txt');
  return (
    <div className="codes">
      <h2>Keep these recovery codes</h2>
      <p>
        If you lose your phone, one of these gets you in. Each works once. They are shown only now, so save them somewhere other than your
        phone.
      </p>
      <ul>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <p className="calls">
        <button onClick={save}>Download</button>
        <button onClick={() => void navigator.clipboard?.writeText(codes.join('\n'))}>Copy</button>
      </p>
      {done && (
        <>
          <label className="check">
            <input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} /> I have saved these codes
          </label>
          <button className="primary" disabled={!kept} onClick={done}>
            Done
          </button>
        </>
      )}
    </div>
  );
}
export function TwoStep({ on }: { on: boolean }) {
  // Turning it on reloads your details, so this remembers that the codes are still being shown.
  const [open, setOpen] = useState<'' | 'setup' | 'off' | 'codes'>(''),
    q = useGet<{ on: boolean; codesLeft: number }>('/auth/mfa'),
    left = q.data?.codesLeft ?? 10;
  const [password, setPassword] = useState(''),
    [code, setCode] = useState(''),
    close = () => {
      setOpen('');
      setPassword('');
      setCode('');
    };
  const off = useSend(() => api('POST', '/auth/mfa/off', { password, code }), close),
    more = useSend<void, { codes: string[] }>(() => api('POST', '/auth/mfa/codes', { code }));
  return (
    <section>
      <h2>
        Two-step sign-in <Badge s={on ? ['On', 'good'] : ['Off', 'plain']} />
      </h2>
      {open === 'setup' ? (
        <MfaSetup done={close} />
      ) : (
        <>
          <p>
            {on
              ? 'You sign in with your password and a code from your phone.'
              : 'Add a code from your phone, so a stolen password alone cannot open your books.'}
          </p>
          {on && left <= 3 && (
            <p className="notice warn">
              You have {left === 0 ? 'no' : left} recovery {left === 1 ? 'code' : 'codes'} left. Make new ones.
            </p>
          )}
          <p className="calls">
            {on ? (
              <>
                <button
                  onClick={() => {
                    more.reset();
                    setOpen('codes');
                  }}
                >
                  New recovery codes
                </button>
                <button
                  className="quiet"
                  onClick={() => {
                    off.reset();
                    setOpen('off');
                  }}
                >
                  Turn off
                </button>
              </>
            ) : (
              <button className="primary" onClick={() => setOpen('setup')}>
                Turn on
              </button>
            )}
          </p>
        </>
      )}
      {open === 'off' && (
        <Dialog title="Turn off two-step sign-in?" onClose={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              off.mutate(undefined);
            }}
          >
            <p>Your account will be protected by your password alone.</p>
            <Text label="Your password" type="password" value={password} set={setPassword} required autoComplete="current-password" />
            <Text label="Code from your app, or a recovery code" value={code} set={setCode} {...CODE} />
            <Problem error={off.error} />
            <div className="form-actions">
              <button className="danger" disabled={off.isPending}>
                Turn off
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open === 'codes' && (
        <Dialog title="New recovery codes" onClose={close}>
          {more.data ? (
            <Codes codes={more.data.codes} done={close} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                more.mutate();
              }}
            >
              <p>Your old codes stop working.</p>
              <Text label="Code from your app" value={code} set={setCode} {...CODE} />
              <Problem error={more.error} />
              <div className="form-actions">
                <button className="primary" disabled={more.isPending}>
                  Make new codes
                </button>
              </div>
            </form>
          )}
        </Dialog>
      )}
    </section>
  );
}
