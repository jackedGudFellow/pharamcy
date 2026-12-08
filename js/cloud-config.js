// The pharmacy's own Supabase project, optionally built into the app so staff
// devices only need to sign in. Both values are public (Supabase → Settings →
// API Keys):
//   url: the Project URL, e.g. 'https://abcd1234.supabase.co'
//   key: the publishable key, 'sb_publishable_…' — never the secret key.
// Left empty on purpose: a copy of the app must not write into a project shared
// by other pharmacies (7lmiq.md F-04, F-16). The owner types their own project
// once on each device, in Settings → Accounts & sync; it is remembered there and
// wins over anything left here.
export const CLOUD = { url: '', key: '' };
