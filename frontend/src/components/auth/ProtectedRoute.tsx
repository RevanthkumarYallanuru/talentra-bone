import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getHomeRouteForRole } from '../../types/auth';
import { LoadingSkeleton } from '../ui/primitives';

export function ProtectedRoute({
  children,
  allowedRoles,
  allowPasswordChange = false,
}: {
  children: React.ReactNode;
  allowedRoles?: string[];
  allowPasswordChange?: boolean;
}) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] p-10 max-w-4xl mx-auto">
        <LoadingSkeleton rows={6} />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (user.mustChangePassword && !allowPasswordChange) {
    return <Navigate to="/change-password" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.roleCode)) {
    return <Navigate to={getHomeRouteForRole(user.roleCode)} replace />;
  }

  return <>{children}</>;
}
