import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { SessionView } from '@khat/contracts';
import { authApi } from '../api/auth.ts';
import { normalizeApiError } from '../api/client.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input } from '../components/ui/Input.tsx';
import { DataTable } from '../components/ui/Table.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import {
  changePasswordSchema,
  updateProfileSchema,
  validateForm,
  type FieldErrors,
} from '../lib/validation.ts';

export function ProfilePage() {
  const { user, refreshUser } = useAuth();
  const { pushToast } = useToast();

  const [fullName, setFullName] = useState(user?.fullName ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [profileErrors, setProfileErrors] = useState<FieldErrors<{ fullName: string; phone: string }>>({});
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwdErrors, setPwdErrors] = useState<FieldErrors<{ currentPassword: string; newPassword: string }>>({});
  const [savingPwd, setSavingPwd] = useState(false);

  const [sessions, setSessions] = useState<SessionView[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError(null);
    try {
      setSessions(await authApi.listSessions());
    } catch (error) {
      setSessionsError(normalizeApiError(error).message);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleProfileSave = async (event: FormEvent) => {
    event.preventDefault();
    const payload = { fullName, phone: phone.trim() ? phone.trim() : null };
    const parsed = validateForm(updateProfileSchema, payload);
    if (!parsed.success) {
      setProfileErrors(parsed.errors);
      return;
    }
    setProfileErrors({});
    setSavingProfile(true);
    try {
      await authApi.updateProfile(parsed.data);
      await refreshUser();
      pushToast({ variant: 'success', title: 'Profile updated' });
    } catch (error) {
      pushToast({ variant: 'error', title: 'Update failed', description: normalizeApiError(error).message });
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordChange = async (event: FormEvent) => {
    event.preventDefault();
    const parsed = validateForm(changePasswordSchema, { currentPassword, newPassword });
    if (!parsed.success) {
      setPwdErrors(parsed.errors);
      return;
    }
    setPwdErrors({});
    setSavingPwd(true);
    try {
      await authApi.changePassword(parsed.data.currentPassword, parsed.data.newPassword);
      pushToast({ variant: 'success', title: 'Password changed', description: 'Please sign in again.' });
      await refreshUser();
    } catch (error) {
      pushToast({ variant: 'error', title: 'Password change failed', description: normalizeApiError(error).message });
    } finally {
      setSavingPwd(false);
    }
  };

  const handleRevokeSession = async (id: string) => {
    try {
      await authApi.revokeSession(id);
      pushToast({ variant: 'info', title: 'Session revoked' });
      await loadSessions();
    } catch (error) {
      pushToast({ variant: 'error', title: 'Could not revoke session', description: normalizeApiError(error).message });
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">Profile & Security</h1>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Profile Details" description="Update your display name and contact phone">
          <form onSubmit={(e) => void handleProfileSave(e)} className="space-y-4">
            <Input
              label="Full name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              error={profileErrors.fullName}
            />
            <Input
              label="Phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              error={profileErrors.phone}
              placeholder="+251911223344"
            />
            <Button type="submit" loading={savingProfile}>
              Save profile
            </Button>
          </form>
        </Card>

        <Card title="Change Password" description="Updating your password revokes all active sessions">
          <form onSubmit={(e) => void handlePasswordChange(e)} className="space-y-4">
            <Input
              label="Current password"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              error={pwdErrors.currentPassword}
            />
            <Input
              label="New password"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              error={pwdErrors.newPassword}
              hint="Minimum 12 characters with letters and at least one number"
            />
            <Button type="submit" loading={savingPwd}>
              Update password
            </Button>
          </form>
        </Card>
      </div>

      <Card
        title="Active Sessions"
        description="Manage devices currently signed in to your account"
      >
        <DataTable
          loading={loadingSessions}
          error={sessionsError}
          onRetry={() => void loadSessions()}
          rows={sessions}
          rowKey={(row) => row.id}
          emptyTitle="No active sessions"
          emptyDescription="You have no other active sessions."
          columns={[
            {
              key: 'agent',
              header: 'Device / User Agent',
              render: (row) => (
                <div className="flex items-center gap-2">
                  <span className="max-w-xs truncate">{row.userAgent ?? 'Unknown client'}</span>
                  {row.current && <Badge tone="success">Current</Badge>}
                </div>
              ),
            },
            {
              key: 'lastUsed',
              header: 'Last Active',
              render: (row) => new Date(row.lastUsedAt).toLocaleString(),
            },
            {
              key: 'expires',
              header: 'Expires',
              render: (row) => new Date(row.expiresAt).toLocaleDateString(),
            },
            {
              key: 'actions',
              header: '',
              render: (row) => (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void handleRevokeSession(row.id)}
                >
                  Revoke
                </Button>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
