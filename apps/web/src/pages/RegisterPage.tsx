import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { normalizeApiError } from '../api/client.ts';
import { AuthLayout } from '../components/layout/AuthLayout.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Input, Select } from '../components/ui/Input.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';
import { registerSchema, validateForm, type FieldErrors } from '../lib/validation.ts';

export function RegisterPage() {
  const { register } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'EXPORTER' | 'BUYER'>('EXPORTER');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<
    FieldErrors<{ fullName: string; email: string; phone: string; role: string; password: string }>
  >({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setServerError(null);
    const payload = {
      fullName,
      email,
      password,
      role,
      ...(phone.trim() ? { phone: phone.trim() } : {}),
    };
    const parsed = validateForm(registerSchema, payload);
    if (!parsed.success) {
      setErrors(parsed.errors);
      return;
    }
    setErrors({});
    setSubmitting(true);
    try {
      await register(parsed.data);
      pushToast({ variant: 'success', title: 'Account created', description: 'Welcome to Khat Trade.' });
      navigate('/dashboard', { replace: true });
    } catch (error) {
      setServerError(normalizeApiError(error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Register as a licensed khat exporter or foreign buyer"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {serverError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {serverError}
          </div>
        )}
        <Input
          label="Full name"
          name="fullName"
          value={fullName}
          onChange={(e) => setFullName(e.target.value)}
          error={errors.fullName}
          placeholder="Abebe Bikila"
        />
        <Input
          label="Email address"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={errors.email}
          placeholder="you@example.com"
        />
        <Input
          label="Phone number (optional)"
          name="phone"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          error={errors.phone}
          hint="International format, e.g. +251911223344"
          placeholder="+251911223344"
        />
        <Select
          label="Account role"
          name="role"
          value={role}
          onChange={(e) => setRole(e.target.value as 'EXPORTER' | 'BUYER')}
          error={errors.role}
          options={[
            { value: 'EXPORTER', label: 'Licensed Exporter' },
            { value: 'BUYER', label: 'Foreign Buyer' },
          ]}
        />
        <Input
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={errors.password}
          hint="Minimum 12 characters with letters and at least one number"
          placeholder="Create a strong password"
        />
        <Button type="submit" loading={submitting} className="w-full">
          Create account
        </Button>
      </form>
      <p className="mt-5 text-center text-xs text-slate-600">
        Already have an account?{' '}
        <Link to="/login" className="font-semibold text-brand-600 hover:text-brand-700">
          Sign in
        </Link>
      </p>
    </AuthLayout>
  );
}
