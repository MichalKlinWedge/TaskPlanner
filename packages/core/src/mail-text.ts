/**
 * Tekst maila bez zależności (wspólne dla `inbound-email` w Edge Functions i importu `.eml` do dokumentów, M23):
 * temat bez przedrostków „Re:” / „Fwd:”, treść bez cytatów i stopki, prosty HTML → tekst.
 */
const SUBJECT_PREFIX = /^\s*(?:\[[^\]]{1,40}\]\s*)?(?:re|fwd?|fw|pd|odp|aw|wg|tr|rv|sv|vs)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]\s*/i;

export function cleanSubject(subject: string | null | undefined): string {
  let s = (subject ?? '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 10 && SUBJECT_PREFIX.test(s); i++) s = s.replace(SUBJECT_PREFIX, '').trim();
  return s;
}

const REPLY_HEADER = /^(?:On .+ wrote:|W dniu .+ (?:pisze|napisał(?:\(a\)|a)?):|Dnia .+ (?:pisze|napisał(?:\(a\)|a)?):|.+ <[^>]+> (?:wrote|napisał(?:\(a\)|a)?):)\s*$/;
const MOBILE_FOOTER = /^(?:Sent from my .+|Wysłane z (?:mojego )?.+|Pobierz Outlook dla .+|Get Outlook for .+)$/i;

/**
 * Treść do opisu: bez cytowanej odpowiedzi (linie `>` i wszystko po „W dniu … napisał:”), bez stopki
 * (`-- `) i dopisków „Wysłane z…”. Przekazana wiadomość (Fwd) zostaje — to ona jest treścią zadania.
 */
export function cleanBody(text: string | null | undefined, maxLength = 20_000): string {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    if (/^-- ?$/.test(line) || /^_{10,}$/.test(line.trim())) break;
    if (REPLY_HEADER.test(line.trim())) break;
    if (/^\s*>/.test(line)) continue;
    if (MOBILE_FOOTER.test(line.trim())) continue;
    out.push(line.replace(/\s+$/, ''));
  }
  const body = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return body.length > maxLength ? `${body.slice(0, maxLength)}…` : body;
}

/** Bardzo prosty HTML → tekst (gdy mail nie ma części tekstowej). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}
