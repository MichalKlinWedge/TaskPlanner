/**
 * Dekodery jednobajtowych stron kodowych dla środowisk, których `TextDecoder` zna tylko UTF-8 (Hermes na
 * telefonie). Polskie maile i pliki bywają w ISO-8859-2 albo Windows-1250; Windows-1252 to zapasowe kodowanie
 * `postal-mime` (a według WHATWG także `latin1` i `us-ascii`). Tabele = bajty 0x80–0xFF według
 * Encoding Standard (sprawdzane w testach z `TextDecoder` z Node); 0x00–0x7F to ASCII.
 */

const HIGH: Record<'iso-8859-2' | 'windows-1250' | 'windows-1252', string> = {
  'iso-8859-2':
    '\u0080\u0081\u0082\u0083\u0084\u0085\u0086\u0087\u0088\u0089\u008A\u008B\u008C\u008D\u008E\u008F\u0090\u0091\u0092\u0093\u0094\u0095\u0096\u0097\u0098\u0099\u009A\u009B\u009C\u009D\u009E\u009F\u00A0\u0104\u02D8\u0141\u00A4\u013D\u015A\u00A7\u00A8\u0160\u015E\u0164\u0179\u00AD\u017D\u017B\u00B0\u0105\u02DB\u0142\u00B4\u013E\u015B\u02C7\u00B8\u0161\u015F\u0165\u017A\u02DD\u017E\u017C\u0154\u00C1\u00C2\u0102\u00C4\u0139\u0106\u00C7\u010C\u00C9\u0118\u00CB\u011A\u00CD\u00CE\u010E\u0110\u0143\u0147\u00D3\u00D4\u0150\u00D6\u00D7\u0158\u016E\u00DA\u0170\u00DC\u00DD\u0162\u00DF\u0155\u00E1\u00E2\u0103\u00E4\u013A\u0107\u00E7\u010D\u00E9\u0119\u00EB\u011B\u00ED\u00EE\u010F\u0111\u0144\u0148\u00F3\u00F4\u0151\u00F6\u00F7\u0159\u016F\u00FA\u0171\u00FC\u00FD\u0163\u02D9',
  'windows-1250':
    '\u20AC\u0081\u201A\u0083\u201E\u2026\u2020\u2021\u0088\u2030\u0160\u2039\u015A\u0164\u017D\u0179\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u0098\u2122\u0161\u203A\u015B\u0165\u017E\u017A\u00A0\u02C7\u02D8\u0141\u00A4\u0104\u00A6\u00A7\u00A8\u00A9\u015E\u00AB\u00AC\u00AD\u00AE\u017B\u00B0\u00B1\u02DB\u0142\u00B4\u00B5\u00B6\u00B7\u00B8\u0105\u015F\u00BB\u013D\u02DD\u013E\u017C\u0154\u00C1\u00C2\u0102\u00C4\u0139\u0106\u00C7\u010C\u00C9\u0118\u00CB\u011A\u00CD\u00CE\u010E\u0110\u0143\u0147\u00D3\u00D4\u0150\u00D6\u00D7\u0158\u016E\u00DA\u0170\u00DC\u00DD\u0162\u00DF\u0155\u00E1\u00E2\u0103\u00E4\u013A\u0107\u00E7\u010D\u00E9\u0119\u00EB\u011B\u00ED\u00EE\u010F\u0111\u0144\u0148\u00F3\u00F4\u0151\u00F6\u00F7\u0159\u016F\u00FA\u0171\u00FC\u00FD\u0163\u02D9',
  'windows-1252':
    '\u20AC\u0081\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u008D\u017D\u008F\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u009D\u017E\u0178\u00A0\u00A1\u00A2\u00A3\u00A4\u00A5\u00A6\u00A7\u00A8\u00A9\u00AA\u00AB\u00AC\u00AD\u00AE\u00AF\u00B0\u00B1\u00B2\u00B3\u00B4\u00B5\u00B6\u00B7\u00B8\u00B9\u00BA\u00BB\u00BC\u00BD\u00BE\u00BF\u00C0\u00C1\u00C2\u00C3\u00C4\u00C5\u00C6\u00C7\u00C8\u00C9\u00CA\u00CB\u00CC\u00CD\u00CE\u00CF\u00D0\u00D1\u00D2\u00D3\u00D4\u00D5\u00D6\u00D7\u00D8\u00D9\u00DA\u00DB\u00DC\u00DD\u00DE\u00DF\u00E0\u00E1\u00E2\u00E3\u00E4\u00E5\u00E6\u00E7\u00E8\u00E9\u00EA\u00EB\u00EC\u00ED\u00EE\u00EF\u00F0\u00F1\u00F2\u00F3\u00F4\u00F5\u00F6\u00F7\u00F8\u00F9\u00FA\u00FB\u00FC\u00FD\u00FE\u00FF',
};

export type SingleByteEncoding = keyof typeof HIGH;

/** Etykiety (WHATWG Encoding Standard) → kodowanie. */
const LABELS: Record<string, SingleByteEncoding> = Object.fromEntries(
  (
    [
      ['iso-8859-2', 'csisolatin2 iso-8859-2 iso-ir-101 iso8859-2 iso88592 iso_8859-2 iso_8859-2:1987 l2 latin2'],
      ['windows-1250', 'cp1250 windows-1250 x-cp1250'],
      [
        'windows-1252',
        'ansi_x3.4-1968 ascii cp1252 cp819 csisolatin1 ibm819 iso-8859-1 iso-ir-100 iso8859-1 iso88591 iso_8859-1 iso_8859-1:1987 l1 latin1 us-ascii windows-1252 x-cp1252',
      ],
    ] as const
  ).flatMap(([encoding, labels]) => labels.split(' ').map((label) => [label, encoding])),
);

/** Kodowanie jednobajtowe dla etykiety (wielkość liter i spacje bez znaczenia); `null` — inne kodowanie. */
export function singleByteEncoding(label: string): SingleByteEncoding | null {
  return LABELS[label.trim().toLowerCase()] ?? null;
}

/** Bajty → tekst w podanym kodowaniu jednobajtowym. */
export function decodeSingleByte(encoding: SingleByteEncoding, bytes: Uint8Array): string {
  const high = HIGH[encoding];
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    const chunk = bytes.subarray(i, i + 8192);
    const codes = new Array<number>(chunk.length);
    for (let j = 0; j < chunk.length; j++) {
      const b = chunk[j]!;
      codes[j] = b < 0x80 ? b : high.charCodeAt(b - 0x80);
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

/**
 * `TextDecoder`, który poza kodowaniami wbudowanego dekodera zna też kodowania jednobajtowe z tego pliku.
 * Wbudowany ma pierwszeństwo, jeśli naprawdę obsługuje etykietę (a nie zamienia jej po cichu na UTF-8).
 * Telefon instaluje go jako globalny `TextDecoder` (polyfills) — `postal-mime` dekoduje wtedy polskie maile.
 */
/** Dekoder w kształcie `TextDecoder` (core nie ma typów DOM). */
export interface DecoderLike {
  readonly encoding: string;
  // Węższy typ wejścia niż w środowiskach (Node, DOM, RN różnią się szczegółami) — każdy wbudowany pasuje.
  decode(input?: Uint8Array, options?: { stream?: boolean }): string;
}
export type DecoderOptions = { fatal?: boolean; ignoreBOM?: boolean };
export type DecoderClass = new (label?: string, options?: DecoderOptions) => DecoderLike;

export function withSingleByteDecoders<C extends DecoderClass>(Base: C): C {
  class Decoder {
    readonly encoding: string;
    readonly fatal: boolean;
    readonly ignoreBOM: boolean;
    private readonly base: DecoderLike | null;
    private readonly single: SingleByteEncoding | null;

    constructor(label = 'utf-8', options?: DecoderOptions) {
      const single = singleByteEncoding(String(label));
      let base: DecoderLike | null = null;
      if (!single) base = new Base(label, options);
      else {
        try {
          const native = new Base(label, options);
          if (native.encoding === single) base = native;
        } catch {
          // Wbudowany nie zna tej etykiety — dekodujemy sami.
        }
      }
      this.base = base;
      this.single = base ? null : single;
      this.encoding = base?.encoding ?? single!;
      this.fatal = options?.fatal ?? false;
      this.ignoreBOM = options?.ignoreBOM ?? false;
    }

    decode(input?: ArrayBuffer | ArrayBufferView, options?: { stream?: boolean }): string {
      if (this.base) return this.base.decode(input as Uint8Array | undefined, options);
      const bytes = !input ? new Uint8Array(0) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
      return decodeSingleByte(this.single!, bytes);
    }
  }
  return Decoder as unknown as C;
}
