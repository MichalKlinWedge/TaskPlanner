import PostalMime from 'postal-mime';
import { afterEach, describe, expect, it } from 'vitest';

import { decodeSingleByte, singleByteEncoding, withSingleByteDecoders } from '../charsets.ts';

const ALL = Uint8Array.from({ length: 256 }, (_, i) => i);

describe('decodeSingleByte', () => {
  it.each(['iso-8859-2', 'windows-1250', 'windows-1252'] as const)('%s = TextDecoder z Node dla wszystkich 256 bajtów', (encoding) => {
    expect(decodeSingleByte(encoding, ALL)).toBe(new TextDecoder(encoding).decode(ALL));
  });

  it('etykiety jak w Encoding Standard', () => {
    expect(singleByteEncoding(' Latin2 ')).toBe('iso-8859-2');
    expect(singleByteEncoding('CP1250')).toBe('windows-1250');
    expect(singleByteEncoding('us-ascii')).toBe('windows-1252');
    expect(singleByteEncoding('utf-8')).toBeNull();
  });

  it('długi tekst (powyżej jednego kawałka)', () => {
    const bytes = new Uint8Array(20_000).fill(0xb1);
    expect(decodeSingleByte('iso-8859-2', bytes)).toBe('ą'.repeat(20_000));
  });
});

describe('withSingleByteDecoders', () => {
  const Native = globalThis.TextDecoder;
  /** Jak Hermes: tylko UTF-8 (inne etykiety — wyjątek). */
  class Utf8Only {
    readonly encoding = 'utf-8';
    readonly fatal = false;
    readonly ignoreBOM = false;
    private readonly inner: InstanceType<typeof TextDecoder>;
    constructor(label = 'utf-8') {
      if (!/^utf-?8$/i.test(String(label).trim())) throw new RangeError(`Unsupported encoding: ${label}`);
      this.inner = new Native('utf-8');
    }
    decode(input?: Uint8Array) {
      return this.inner.decode(input);
    }
  }
  afterEach(() => {
    globalThis.TextDecoder = Native;
  });

  it('UTF-8 dekoduje wbudowany, jednobajtowe — własne', () => {
    const D = withSingleByteDecoders(Utf8Only as unknown as typeof TextDecoder);
    expect(new D().decode(new TextEncoder().encode('żółw'))).toBe('żółw');
    const latin2 = new D('iso-8859-2');
    expect(latin2.encoding).toBe('iso-8859-2');
    expect(latin2.decode(Uint8Array.from([0xbf, 0xf3, 0xb3, 0x77]))).toBe('żółw');
    expect(() => new D('shift_jis')).toThrow();
  });

  it('postal-mime z dekoderem „tylko UTF-8” + jednobajtowe: polskie znaki z trzech kodowań', async () => {
    globalThis.TextDecoder = withSingleByteDecoders(Utf8Only as unknown as typeof TextDecoder);
    const mail = (charset: string, subject: string, body: string) =>
      ['From: a@x', `Subject: ${subject}`, 'MIME-Version: 1.0', `Content-Type: text/plain; charset=${charset}`, 'Content-Transfer-Encoding: quoted-printable', '', body, ''].join('\r\n');
    const cases = [
      mail('iso-8859-2', '=?ISO-8859-2?Q?Za=BF=F3=B3=E6_g=EA=B6l=B1_ja=BC=F1?=', 'Za=BF=F3=B3=E6 g=EA=B6l=B1 ja=BC=F1'),
      mail('windows-1250', '=?windows-1250?Q?Za=BF=F3=B3=E6_g=EA=9Cl=B9_ja=9F=F1?=', 'Za=BF=F3=B3=E6 g=EA=9Cl=B9 ja=9F=F1'),
      mail('utf-8', '=?UTF-8?Q?Za=C5=BC=C3=B3=C5=82=C4=87_g=C4=99=C5=9Bl=C4=85_ja=C5=BA=C5=84?=', 'Za=C5=BC=C3=B3=C5=82=C4=87 g=C4=99=C5=9Bl=C4=85 ja=C5=BA=C5=84'),
    ];
    for (const eml of cases) {
      const parsed = await PostalMime.parse(eml);
      expect([parsed.subject, parsed.text?.trim()]).toEqual(['Zażółć gęślą jaźń', 'Zażółć gęślą jaźń']);
    }
  });
});
