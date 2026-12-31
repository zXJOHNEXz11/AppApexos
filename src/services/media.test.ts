import { describe, expect, it } from 'vitest';
import { isHeifBytes } from './media';

const header = (brand: string) => new Uint8Array([0, 0, 0, 24, ...'ftyp'.split('').map((c) => c.charCodeAt(0)), ...brand.split('').map((c) => c.charCodeAt(0)), 0, 0, 0, 0]);

describe('isHeifBytes', () => {
  it('reconoce las marcas HEIF/HEIC', () => {
    for (const brand of ['heic', 'heix', 'mif1', 'msf1', 'hevc']) expect(isHeifBytes(header(brand))).toBe(true);
  });
  it('no confunde JPEG, PNG ni AVIF', () => {
    expect(isHeifBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]))).toBe(false);
    expect(isHeifBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]))).toBe(false);
    expect(isHeifBytes(header('avif'))).toBe(false);
  });
  it('ignora archivos demasiado cortos', () => {
    expect(isHeifBytes(new Uint8Array([0, 0, 0]))).toBe(false);
  });
});
