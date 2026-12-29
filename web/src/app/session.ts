import { keep } from '../pages/till/offline';
import { api, OrgInfo, queryClient, setOrg } from '../lib/api';
export interface Invitation {
  id: string;
  business: string;
  invitedBy: string | null;
}
export interface Me {
  user: { id: string; name: string; email: string; mfa: boolean; operator: boolean; mayCreate: boolean };
  orgs: OrgInfo[];
  invitations: Invitation[];
  canEmail: boolean;
  canLogo: boolean;
}
export async function signOut() {
  await api('POST', '/auth/logout');
  keep(null);
  setOrg('');
  queryClient.clear();
  window.location.href = '/';
}
