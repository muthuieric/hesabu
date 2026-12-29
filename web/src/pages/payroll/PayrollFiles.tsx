import { Dialog, Menu } from '../../components/ui';
import { download, useSend } from '../../lib/api';
export function PayrollFiles({ id, slug, posted, slips }: { id: string; slug: string; posted: boolean; slips: any[] }) {
  const get = useSend((v: [string, string]) => download(`/payroll/runs/${id}/${v[0]}`, v[1])),
    by = (m: string) => slips.some((s) => s.employee.pay_method === m);
  const files: [string, string, string][] = [
    ['csv', `payroll-${slug}.csv`, 'Payroll summary'],
    ...(posted
      ? [
          ['files/paye', `paye-sheet-b-${slug}.csv`, 'PAYE details for KRA'],
          ['files/nssf', `nssf-${slug}.xlsx`, 'NSSF file'],
          ['files/sha', `sha-${slug}.xlsx`, 'SHA file'],
          ...(slips.some((s) => s.items.some((i: any) => i.loanId)) ? [['files/helb', `helb-${slug}.csv`, 'HELB deductions']] : []),
          ...(by('bank') ? [['files/bank', `salaries-bank-${slug}.csv`, 'Salaries paid by bank']] : []),
          ...(by('mpesa') ? [['files/mpesa', `salaries-mpesa-${slug}.csv`, 'Salaries paid by M-Pesa']] : []),
        ]
      : []),
  ] as [string, string, string][];
  return (
    <>
      <Menu label={get.isPending ? 'Downloading…' : 'Downloads'} className="right">
        {files.map(([p, n, l]) => (
          <button key={p} onClick={() => get.mutate([p, n])}>
            {l}
          </button>
        ))}
      </Menu>
      {get.error && (
        <Dialog title="The file was not made" onClose={() => get.reset()}>
          <p>{get.error.message}</p>
        </Dialog>
      )}
    </>
  );
}
