export const FALLBACK_AUTHOR_NAME = 'Pengguna Aksesin';

// Nama penampil publik: nama depan + inisial nama belakang ("Naufal P."), demi privasi.
// Sumbernya selalu full_name akun di Supabase Auth, tidak pernah nama dari isi request.
export function formatAuthorName(fullName: unknown): string {
  if (typeof fullName !== 'string') return FALLBACK_AUTHOR_NAME;
  const words = fullName.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const first = words.at(0);
  if (!first) return FALLBACK_AUTHOR_NAME;
  const firstName = Array.from(first).slice(0, 60).join('');
  if (words.length === 1) return firstName;
  const initial = Array.from(words.at(-1) ?? '').at(0)?.toLocaleUpperCase('id-ID');
  return initial ? `${firstName} ${initial}.` : firstName;
}
