import { describe, expect, it } from 'vitest';
import { isIos, urlBase64ToBytes } from './push';

describe('push', () => {
  it('convierte la llave VAPID base64url a bytes (con y sin relleno)', () => {
    // "hola?>" en base64 estándar es "aG9sYT8+"; en base64url "aG9sYT8-"
    expect(Array.from(urlBase64ToBytes('aG9sYT8-'))).toEqual([104, 111, 108, 97, 63, 62]);
    // sin relleno: "ab" = "YWI"
    expect(Array.from(urlBase64ToBytes('YWI'))).toEqual([97, 98]);
  });

  it('detecta iPhone/iPad', () => {
    expect(isIos('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe(true);
    expect(isIos('Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120')).toBe(false);
  });
});
