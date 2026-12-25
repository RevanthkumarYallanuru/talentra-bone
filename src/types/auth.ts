export interface RoleAssignment {
  roleCode: string;
  accountId: number | null;
  accountName?: string | null;
  organisationId: number | null;
  organisationName?: string | null;
  organisationType?: string | null;
  verificationStatus?: string | null;
}

export interface AuthContext {
  sessionId: number;
  userId: number;
  email: string;
  displayName: string | null;
  roleCode: string;
  roles: RoleAssignment[];
  accountId: number | null;
  organisationId: number | null;
  organisationType?: string | null;
  mustChangePassword: boolean;
  permissions: string[];
}

export class ApiError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
