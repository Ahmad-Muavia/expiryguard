// Sign-in for the cloud database (Supabase Auth, email + password).
import { supabase } from './supabaseClient.js';

const friendly = (error) => {
  const m = error?.message || 'Something went wrong.';
  if (/invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/email not confirmed/i.test(m)) return 'Please confirm your email first (check your inbox), then sign in.';
  if (/failed to fetch|network/i.test(m)) return 'Cannot reach the database. Check your internet connection.';
  return m;
};

export async function getUser() {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.user ?? null;
}

/** Calls cb(user | null) whenever the user signs in or out. Returns an unsubscribe function. */
export function onAuthChange(cb) {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((_event, session) => cb(session?.user ?? null));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw new Error(friendly(error));
  return data.user;
}

/** Returns { user, needsConfirmation } - with email confirmation on, the user must click the link first. */
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
  if (error) throw new Error(friendly(error));
  return { user: data.user, needsConfirmation: !data.session };
}

export async function signOut() {
  if (supabase) await supabase.auth.signOut();
}
