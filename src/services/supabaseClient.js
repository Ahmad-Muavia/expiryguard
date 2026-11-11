// Supabase connection (cloud database, sign-in and photo storage).
//
// Configured with two values in a .env.local file in the project folder (see .env.example):
//   VITE_SUPABASE_URL=https://<your project>.supabase.co
//   VITE_SUPABASE_ANON_KEY=<the project's anon / publishable key>
// The anon key is meant to be in the browser: what each user can see is enforced by the row level
// security policies in supabase/schema.sql. Never put the service_role key here.
//
// Without these values the app keeps working with browser storage only (see storageService.js).
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env?.VITE_SUPABASE_URL || '';
const key = import.meta.env?.VITE_SUPABASE_ANON_KEY || '';

export const isCloudConfigured = Boolean(url && key);

export const supabase = isCloudConfigured
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

export const PHOTO_BUCKET = 'scan-photos';
