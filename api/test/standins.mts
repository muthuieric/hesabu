// Stand-ins for Safaricom and Paystack, so that no test ever reaches the real ones.
import { createServer } from 'node:http';

export const LIVE = 'sk_live_abcdefghij1234',
  TEST = 'sk_test_abcdefghij1234';
/** calls and opened: what Hesabu asked for. prompts and pays: how each one ended, which a test sets. */
export const calls: any[] = [],
  prompts = new Map<string, string>(),
  opened: any[] = [],
  pays = new Map<string, any>();
export const lastPrompt = () => [...prompts.keys()].at(-1)!;
/** The customer finishes paying on Paystack's page. */
export const payCard = (ref: string, o: object = {}) => {
  const p = opened.find((x) => x.reference === ref);
  pays.set(ref, {
    status: 'success',
    amount: Number(p.amount),
    fees: 2900,
    currency: 'KES',
    domain: 'live',
    paid_at: new Date().toISOString(),
    ...o,
  });
};
export async function startStandIns() {
  const server = createServer((q, r) => {
    let raw = '';
    q.on('data', (c) => (raw += c));
    q.on('end', () => {
      const b = raw ? JSON.parse(raw) : null,
        send = (o: object, code = 200) => {
          r.writeHead(code, { 'content-type': 'application/json' });
          r.end(JSON.stringify(o));
        };
      const url = q.url!;
      if (url.startsWith('/oauth')) return send({ access_token: 't', expires_in: '3599' });
      if (url.includes('processrequest')) {
        calls.push(b);
        const id = `ws_${prompts.size + 1}`;
        prompts.set(id, '');
        return send({ ResponseCode: '0', CheckoutRequestID: id });
      }
      if (url.includes('stkpushquery')) {
        const c = prompts.get(b?.CheckoutRequestID);
        return c ? send({ ResponseCode: '0', ResultCode: c }) : send({ errorCode: '500.001.1001', errorMessage: 'processing' }, 500);
      }
      if (url.startsWith('/transaction?')) return send({ status: true, data: [] });
      if (url === '/transaction/initialize') {
        opened.push(b);
        pays.set(b.reference, { status: 'abandoned', amount: Number(b.amount), currency: 'KES', domain: 'live' });
        return send({
          status: true,
          data: { authorization_url: `https://checkout.paystack.com/${opened.length}`, reference: b.reference },
        });
      }
      const ref = url.split('/').at(-1)!,
        p = pays.get(ref);
      return p
        ? send({ status: true, data: { ...p, reference: ref } })
        : send({ status: false, message: 'Transaction reference not found' }, 400);
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  process.env.DARAJA_BASE_URL = process.env.PAYSTACK_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.APP_SECRET = 'x'.repeat(40);
  process.env.MPESA_ADDRESSES = '127.0.0.1, 10.0.0.0/8'; // where test messages come from
  process.env.PUBLIC_URL = 'https://books.example.test';
  return server;
}
