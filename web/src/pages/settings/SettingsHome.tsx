import { Link } from 'react-router-dom';
import { Icon, sectionsFor } from '../../components/nav';
import { Page, useOrg } from '../../components/ui';
import { t } from '../../lib/i18n';

const PICTURE: Record<string, string> = {
  'Your business': 'till',
  'People and safety': 'people',
  'Money and messages': 'bank',
  Data: 'folder',
  Help: 'chat',
  'This server': 'gear',
};
/** Every setting, grouped by what someone came to do. What a person may not open is left out. */
const GROUPS: [string, [string, string][]][] = [
  [
    'Your business',
    [
      ['/settings/business', 'Name, logo, contacts, how customers pay you, and closing the books.'],
      ['/settings/features', 'Turn parts of Hesabu on or off.'],
      ['/settings/branches', 'Shops and stores.'],
      ['/settings/vat', 'The taxes you are registered for, and VAT rates.'],
    ],
  ],
  [
    'People and safety',
    [
      ['/settings/people', 'Who can open this business, and who approves large payments.'],
      ['/settings/roles', 'What each kind of person can see and change.'],
      ['/settings/activity', 'Who did what, and when.'],
      ['/settings/account', 'Your password, two-step sign-in and devices.'],
    ],
  ],
  [
    'Money and messages',
    [
      ['/connections', 'M-Pesa, KRA eTIMS, receipt reading, and access for other software.'],
      ['/settings/reminders', 'Follow up unpaid invoices by email and text message.'],
      ['/settings/subscription', 'What this business pays for Hesabu.'],
    ],
  ],
  [
    'Data',
    [
      ['/import', 'Bring in customers, products, unpaid invoices and balances from another system.'],
      ['/settings/data', 'Download everything you have here.'],
    ],
  ],
  ['Help', [['/settings/support', 'Write to the people who run Hesabu.']]],
  [
    'This server',
    [
      ['/settings/requests', 'Approve people who want an account, and read messages from the Contact page.'],
      ['/settings/invite', 'Let someone set up a business of their own.'],
      ['/settings/plans', 'What businesses pay you, and who has paid.'],
    ],
  ],
];
export function SettingsHome() {
  const tabs = sectionsFor(useOrg()).find((s) => s.name === 'Settings')!.tabs;
  return (
    <Page title="Settings">
      <div className="report-list">
        {GROUPS.map(([g, l]) => [g, l.filter(([to]) => tabs.some((x) => x.to === to))] as const)
          .filter(([, l]) => l.length)
          .map(([g, l]) => (
            <section key={g}>
              <h2>
                <Icon name={PICTURE[g]} />
                {t(g)}
              </h2>
              <ul>
                {l.map(([to, about]) => (
                  <li key={to}>
                    <Link to={to}>
                      <b>{tabs.find((x) => x.to === to)!.shown}</b>
                      <span>{t(about)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
      </div>
    </Page>
  );
}
