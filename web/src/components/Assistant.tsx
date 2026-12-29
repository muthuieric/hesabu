import { createContext, FormEvent, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, today } from '../lib/api';
import { Icon } from './nav';

interface Answer {
  text: string;
  rows?: { label: string; value: string; to?: string }[];
  links?: { label: string; to: string }[];
  more?: string[];
}
interface Turn {
  who: 'you' | 'assistant';
  text: string;
  answer?: Answer;
  failed?: boolean;
}
export type Chat = ReturnType<typeof useAssistant>;
export const AssistantContext = createContext<Chat>(null!);
export const useChat = () => useContext(AssistantContext);

const START = {
  ask: ['Who owes me money?', 'How much cash do I have?', 'Did I make a profit this month?', 'When are my taxes due?'],
  help: ['What is Hesabu?', 'How do I get an account?', 'When are Kenyan taxes due?', 'Is my data safe?'],
};
/** One conversation. "help" is for visitors and knows only about Hesabu. "ask" is for people in a business and can also look up their figures. */
export function useAssistant(kind: 'help' | 'ask') {
  const [open, setOpen] = useState(false),
    [turns, setTurns] = useState<Turn[]>([]),
    [busy, setBusy] = useState(false);
  const ask = async (question: string) => {
    const q = question.trim().slice(0, 400);
    if (!q || busy) return;
    const before = turns
      .filter((t) => !t.failed)
      .slice(-6)
      .map(({ who, text }) => ({ who, text: text.slice(0, 1500) }));
    setOpen(true);
    setBusy(true);
    setTurns((t) => [...t, { who: 'you', text: q }]);
    try {
      const a = await api<Answer>('POST', `/assistant/${kind}`, { question: q, before, ...(kind === 'ask' ? { today: today() } : {}) });
      setTurns((t) => [...t, { who: 'assistant', text: a.text, answer: a }]);
    } catch (e) {
      setTurns((t) => [...t, { who: 'assistant', text: (e as Error).message, failed: true }]);
    } finally {
      setBusy(false);
    }
  };
  return { kind, open, turns, busy, ask, show: () => setOpen(true), hide: () => setOpen(false), clear: () => setTurns([]) };
}

export function AssistantPanel({ chat }: { chat: Chat }) {
  const [text, setText] = useState(''),
    end = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    { open, turns, busy } = chat;
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [turns, busy, open]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') chat.hide();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);
  if (!open) return null;
  const send = (e: FormEvent) => {
      e.preventDefault();
      void chat.ask(text);
      setText('');
    },
    more = turns.length ? turns.at(-1)!.answer?.more : START[chat.kind];
  return (
    <section className="assistant" role="dialog" aria-label="Ask Hesabu">
      <header>
        <h2>Ask Hesabu</h2>
        {turns.length > 0 && (
          <button className="quiet" onClick={chat.clear}>
            Start again
          </button>
        )}
        <button className="quiet" onClick={chat.hide}>
          Close
        </button>
      </header>
      <div className="talk" aria-live="polite">
        {turns.length === 0 && (
          <p className="muted">
            {chat.kind === 'ask'
              ? 'Ask about your figures, or how to do something. It only looks things up, and shows only what your access allows.'
              : 'Ask what Hesabu does, how to join, or about tax dates in Kenya.'}
          </p>
        )}
        {turns.map((t, i) => (
          <div key={i} className={t.who === 'you' ? 'said' : 'answer'}>
            <p className={t.failed ? 'late' : ''}>{t.text}</p>
            {t.answer?.rows && (
              <table>
                <tbody>
                  {t.answer.rows.map((r) => (
                    <tr key={r.label}>
                      <td>{r.to ? <Link to={r.to}>{r.label}</Link> : r.label}</td>
                      <td className="r num">{r.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {t.answer?.links && (
              <p className="calls">
                {t.answer.links.map((l) => (
                  <Link key={l.to} to={l.to}>
                    Open {l.label}
                  </Link>
                ))}
              </p>
            )}
          </div>
        ))}
        {busy && (
          <p className="muted" role="status">
            Looking…
          </p>
        )}
        {!busy && more && more.length > 0 && (
          <div className="chips">
            {more.map((m) => (
              <button key={m} onClick={() => void chat.ask(m)}>
                {m}
              </button>
            ))}
          </div>
        )}
        <div ref={end} />
      </div>
      <form onSubmit={send}>
        <input
          ref={input}
          aria-label="Your question"
          placeholder="Type a question"
          value={text}
          maxLength={400}
          onChange={(e) => setText(e.target.value)}
        />
        <button className="primary" disabled={busy || !text.trim()}>
          Ask
        </button>
      </form>
    </section>
  );
}
