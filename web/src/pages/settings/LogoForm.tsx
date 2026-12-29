import { useEffect, useState } from 'react';
import { Problem, useOrg } from '../../components/ui';
import { api, useSend } from '../../lib/api';
export function LogoForm({ canLogo }: { canLogo: boolean }) {
  const org = useOrg(),
    owner = org.role === 'owner',
    [bad, setBad] = useState(''),
    [preview, setPreview] = useState('');
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );
  const send = useSend(
    async (f: File) => {
      const r = await fetch('/api/orgs/current/logo', {
        method: 'POST',
        body: f,
        headers: { 'content-type': f.type, 'x-org-id': org.id },
      }).catch(() => {
        throw new Error('Cannot reach the server. Check your connection and try again.');
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.message ?? 'The logo could not be saved.');
    },
    () => setPreview(''),
  );
  const drop = useSend(() => api('DELETE', '/orgs/current/logo'));
  const pick = (f?: File) => {
    setBad('');
    send.reset();
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return setBad('Use a PNG, JPEG or WebP picture.');
    if (f.size > 5_000_000) return setBad('That picture is too big. The limit is 5 MB.');
    setPreview(URL.createObjectURL(f));
    send.mutate(f, { onError: () => setPreview('') });
  };
  const shown = preview || org.logo;
  return (
    <section className="logo-form">
      <h2>Logo</h2>
      <div>
        {shown ? (
          <span className="logo-box">
            <img src={shown} alt={`${org.name} logo`} />
          </span>
        ) : (
          <span className="logo-box none">No logo yet</span>
        )}
        <div>
          <p className="muted">
            Shown here and printed on invoices, quotes, credit notes and payslips. A wide PNG with a clear background looks best.
          </p>
          {owner &&
            (canLogo ? (
              <p className="calls">
                <label className="button file">
                  {send.isPending ? 'Saving…' : org.logo ? 'Change logo' : 'Add a logo'}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={send.isPending}
                    onChange={(e) => {
                      pick(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
                {org.logo && !send.isPending && (
                  <button
                    type="button"
                    className="quiet"
                    disabled={drop.isPending}
                    onClick={() => window.confirm('Remove the logo?') && drop.mutate(undefined)}
                  >
                    Remove
                  </button>
                )}
              </p>
            ) : (
              <p className="notice warn">
                To add logos, put your CLOUDINARY_URL in api/.env and restart. Cloudinary shows it under Settings, API Keys.
              </p>
            ))}
        </div>
      </div>
      {bad && (
        <p className="notice bad" role="alert">
          {bad}
        </p>
      )}
      <Problem error={send.error ?? drop.error} />
    </section>
  );
}
