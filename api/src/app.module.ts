import { Controller, Get, Module, Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ApprovalsController } from './approvals/approvals';
import { Assets, AssetsController } from './assets/assets';
import { BillingController, OperatorBillingController } from './billing/billing';
import { SubscriptionPay, SubscriptionPayController } from './billing/pay';
import { ImportController } from './importing/importing';
import { KeysController } from './keys/keys';
import { Reminders, RemindersController } from './reminders/reminders';
import { TillController, Tills } from './till/till';
import { LocationsController } from './locations/locations';
import { AccountsController } from './accounts/accounts';
import { Ai, AiController } from './ai/ai';
import { Assistant, AssistantController } from './assistant/assistant';
import { AccessGuard } from './auth/access.guard';
import { AuthController } from './auth/auth';
import { Invites, OperatorController, OrgInvitesController } from './auth/invites';
import { Mfa } from './auth/mfa';
import { OperatorRequestsController, RequestsController } from './auth/requests';
import { Sessions } from './auth/sessions';
import { Banking, BankingController } from './banking/banking';
import { BudgetsController } from './budgets/budgets';
import { CacheInterceptor } from './common/cache';
import { ErrorFilter, Public } from './common/http';
import { Confirm } from './auth/confirm';
import { AddressGuard, Limits } from './common/limits';
import { ContactsController } from './contacts/contacts';
import { AccountLinkController, AccountLinks, AccountPageController } from './contacts/account';
import { NotesController } from './contacts/notes';
import { StatementController } from './contacts/statement';
import { Credits, CreditsController } from './credits/credits';
import { Db } from './db/db.service';
import { Documents, DocumentsController } from './documents/documents';
import { Settle } from './documents/settle';
import { Links, LinksController, SharedController } from './documents/links';
import { env } from './env';
import { Etims, EtimsController } from './etims/etims';
import { EtimsPurchasesController } from './etims/purchases';
import { Expenses, ExpensesController } from './expenses/expenses';
import { ExportController } from './export/export';
import { FilesController } from './files/files';
import { JournalController, Ledger } from './ledger/ledger';
import { Mail, MailController } from './mail/mail';
import { CardHooks, Cards, CardsController } from './cards/cards';
import { Mpesa, MpesaController, MpesaHooks } from './mpesa/mpesa';
import { Orgs, OrgsController } from './orgs/orgs';
import { RolesController } from './orgs/roles';
import { Payments, PaymentsController } from './payments/payments';
import { LeaveController } from './payroll/leave';
import { Loans, LoansController } from './payroll/loans';
import { MineController } from './payroll/mine';
import { Payroll, PayrollController } from './payroll/payroll';
import { ReturnsController } from './payroll/returns';
import { ProjectsController } from './projects/projects';
import { TimeController } from './projects/time';
import { Recurring, RecurringController } from './recurring/recurring';
import { ClientsController } from './reports/clients';
import { ReportsController } from './reports/reports';
import { TaxLinesController } from './reports/tax-lines';
import { SearchController } from './search/search';
import { ItemsController, Stock } from './stock/stock';
import { Calendar, CalendarController } from './taxes/calendar';
import { Taxes, TaxesController } from './taxes/taxes';

@Controller('health')
class HealthController {
  constructor(private readonly db: Db) {}
  @Public() @Get() async check() {
    await this.db.pool.query('SELECT 1');
    return { ok: true };
  }
}

/** The parts of the app, by area. An area is a controller (its addresses) and usually a service (its rules). */
const AREAS: Record<string, { controllers: Type[]; providers: Type[] }> = {
  signIn: {
    controllers: [
      AuthController,
      RequestsController,
      OperatorController,
      OperatorRequestsController,
      OperatorBillingController,
      BillingController,
      KeysController,
    ],
    providers: [Sessions, Mfa, Invites],
  },
  business: {
    controllers: [
      OrgsController,
      RolesController,
      OrgInvitesController,
      ApprovalsController,
      LocationsController,
      ImportController,
      ExportController,
      FilesController,
      SearchController,
    ],
    providers: [Orgs],
  },
  sales: {
    controllers: [
      DocumentsController,
      LinksController,
      SharedController,
      ContactsController,
      StatementController,
      NotesController,
      AccountLinkController,
      AccountPageController,
      PaymentsController,
      CreditsController,
      RecurringController,
      MailController,
      RemindersController,
      TillController,
    ],
    providers: [Documents, Settle, Links, AccountLinks, Payments, Credits, Recurring, Mail, Reminders, Tills],
  },
  costs: { controllers: [ExpensesController, ItemsController, ProjectsController, TimeController], providers: [Expenses, Stock] },
  books: {
    controllers: [AccountsController, JournalController, BankingController, BudgetsController, AssetsController],
    providers: [Ledger, Banking, Assets],
  },
  payroll: {
    controllers: [LoansController, PayrollController, ReturnsController, LeaveController, MineController],
    providers: [Payroll, Loans],
  },
  reports: {
    controllers: [ReportsController, ClientsController, TaxLinesController, TaxesController, CalendarController],
    providers: [Taxes, Calendar],
  },
  connections: {
    controllers: [
      SubscriptionPayController,
      MpesaController,
      MpesaHooks,
      CardsController,
      CardHooks,
      EtimsController,
      EtimsPurchasesController,
      AiController,
      AssistantController,
    ],
    providers: [SubscriptionPay, Mpesa, Cards, Etims, Ai, Assistant],
  },
};
const all = Object.values(AREAS);

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: () => env.perAddress }],
      errorMessage: 'Too many requests from this connection. Wait a minute and try again.',
    }),
  ],
  controllers: [HealthController, ...all.flatMap((a) => a.controllers)],
  providers: [
    Db,
    Limits,
    Confirm,
    ...all.flatMap((a) => a.providers),
    { provide: APP_GUARD, useClass: AddressGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_INTERCEPTOR, useClass: CacheInterceptor },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
})
export class AppModule {}
