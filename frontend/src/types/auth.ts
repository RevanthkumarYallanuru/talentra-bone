export type PrimaryRole =
  | 'SUPER_ADMIN'
  | 'ADMIN'
  | 'CANDIDATE'
  | 'ORGANISATION_ADMIN'
  | 'RECRUITER'
  | 'CONSULTANT';

export interface AuthUser {
  sessionId: number;
  userId: number;
  email: string;
  displayName: string | null;
  roleCode: string;
  accountId: number | null;
  organisationId: number | null;
  mustChangePassword: boolean;
  permissions: string[];
}

export function getHomeRouteForRole(roleCode: string): string {
  switch (roleCode) {
    case 'SYSTEM_ADMIN':
      return '/super-admin/dashboard';
    case 'SUPPORT':
    case 'AUDITOR':
    case 'ANALYST':
      return '/admin/dashboard';
    case 'ACCOUNT_ADMIN':
      return '/organisation/dashboard';
    case 'RECRUITER':
    case 'HIRING_MANAGER':
      return '/recruiter/dashboard';
    case 'CONSULTANT':
      return '/consultant/dashboard';
    case 'CANDIDATE':
    case 'GIG_WORKER':
    default:
      return '/candidate/dashboard';
  }
}

export function getRoleDisplayLabel(roleCode: string): string {
  const labels: Record<string, string> = {
    SYSTEM_ADMIN: 'Super Admin',
    ACCOUNT_ADMIN: 'Organisation Admin',
    RECRUITER: 'Recruiter',
    HIRING_MANAGER: 'Hiring Manager',
    CANDIDATE: 'Candidate',
    GIG_WORKER: 'Gig Worker',
    CONSULTANT: 'Consultant',
    AUDITOR: 'Auditor',
    SUPPORT: 'Admin / Support',
    ANALYST: 'Analyst',
  };
  return labels[roleCode] || roleCode;
}
