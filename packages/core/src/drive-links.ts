/**
 * Linki Dysku Google bez API (etap G0, `docs/DOKUMENTY_GOOGLE_DRIVE.md`): rozpoznanie adresu
 * Dokumentu / Arkusza / Prezentacji / Formularza / Rysunku / pliku / folderu na Dysku, id pliku
 * (późniejsze etapy łączą po nim wersje z API), czytelna nazwa i tytuł strony bez dopisku Google.
 */

export type DriveLinkType = 'document' | 'spreadsheet' | 'presentation' | 'form' | 'drawing' | 'file' | 'folder';

export interface DriveLink {
  type: DriveLinkType;
  /** Id pliku / folderu na Dysku (opublikowany formularz `forms/d/e/…` ma id publikacji). */
  id: string;
}

export const DRIVE_LINK_TYPE: Record<DriveLinkType, string> = {
  document: 'Dokument Google',
  spreadsheet: 'Arkusz Google',
  presentation: 'Prezentacja Google',
  form: 'Formularz Google',
  drawing: 'Rysunek Google',
  file: 'Plik na Dysku Google',
  folder: 'Folder na Dysku Google',
};

export const DRIVE_LINK_ICON: Record<DriveLinkType, string> = {
  document: '📘',
  spreadsheet: '📗',
  presentation: '📙',
  form: '🟪',
  drawing: '🖍️',
  file: '☁️',
  folder: '📂',
};

const DOCS_TYPES: Record<string, DriveLinkType> = {
  document: 'document',
  spreadsheets: 'spreadsheet',
  presentation: 'presentation',
  forms: 'form',
  drawings: 'drawing',
  file: 'file',
};

/** Id plików Dysku: litery, cyfry, `-`, `_`; krótsze to raczej nie id. */
const DRIVE_ID = /^[A-Za-z0-9_-]{10,}$/;

/** Adres Dysku / Dokumentów Google → rodzaj i id; inny adres → `null`. */
export function driveLink(url: string | null | undefined): DriveLink | null {
  let parsed: URL;
  try {
    parsed = new URL((url ?? '').trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  // Stare adresy Workspace mają `/a/<domena>/`, konta dodatkowe — `/u/<n>/`.
  const raw = parsed.pathname.split('/').filter(Boolean);
  const parts: string[] = [];
  for (let i = raw[0] === 'a' ? 2 : 0; i < raw.length; i++) {
    if (raw[i] === 'u' && /^\d+$/.test(raw[i + 1] ?? '')) i++;
    else parts.push(raw[i]!);
  }
  const valid = (id: string | null | undefined): id is string => !!id && DRIVE_ID.test(id);

  if (host === 'docs.google.com') {
    const type = DOCS_TYPES[parts[0] ?? ''];
    if (!type) return null;
    // `forms/d/e/<id>/viewform` = opublikowany formularz.
    const id = parts[1] === 'd' ? (parts[2] === 'e' ? parts[3] : parts[2]) : null;
    return valid(id) ? { type, id } : null;
  }
  if (host === 'drive.google.com') {
    if (parts[0] === 'file' && parts[1] === 'd') return valid(parts[2]) ? { type: 'file', id: parts[2] } : null;
    if (parts[0] === 'drive' && parts[1] === 'folders') return valid(parts[2]) ? { type: 'folder', id: parts[2] } : null;
    if (parts[0] === 'open' || parts[0] === 'uc' || parts[0] === 'file') {
      const id = parsed.searchParams.get('id');
      return valid(id) ? { type: 'file', id } : null;
    }
  }
  return null;
}

/** Czy dwa adresy wskazują ten sam plik na Dysku (inne `/edit`, `?usp=sharing`, konto `/u/1/`). */
export function sameDriveFile(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = driveLink(a);
  const y = driveLink(b);
  return !!x && !!y && x.id === y.id;
}

/** Dopiski w tytułach stron Google (ang. i pol.), np. „Budżet - Arkusze Google”. */
const GOOGLE_SUFFIX = /\s+[-–—]\s+(Google (Docs|Sheets|Slides|Forms|Drawings|Drive)|Dokumenty Google|Arkusze Google|Prezentacje Google|Formularze Google|Rysunki Google|Dysk Google)\s*$/i;
/** Strona logowania zamiast pliku (prywatny plik bez sesji w `link-preview`). */
const SIGN_IN = /(sign[\s-]?in|log[\s-]?in|zaloguj|logowanie)/i;
const PRODUCT_ONLY = /^(Google (Docs|Sheets|Slides|Forms|Drawings|Drive)|Dokumenty Google|Arkusze Google|Prezentacje Google|Formularze Google|Rysunki Google|Dysk Google|Google Drive: Sign-in|Meet Google Drive.*)$/i;

/**
 * Tytuł podglądu strony dla linku: przy Dysku bez dopisku produktu, a strona logowania / sama nazwa
 * produktu → `null` (prywatny plik — lepiej zostawić nazwę „Arkusz Google” niż „Zaloguj się”).
 */
export function drivePreviewTitle(url: string, title: string | null | undefined): string | null {
  if (!title || !driveLink(url)) return title ?? null;
  const trimmed = title.replace(GOOGLE_SUFFIX, '').trim();
  if (!trimmed || PRODUCT_ONLY.test(trimmed) || PRODUCT_ONLY.test(title.trim()) || (SIGN_IN.test(title) && /google/i.test(title))) return null;
  return trimmed;
}
