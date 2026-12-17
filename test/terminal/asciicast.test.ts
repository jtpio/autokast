import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCast, parseCast } from '../../src/terminal/asciicast.ts';

describe('parseCast', () => {
  it('reads version 2, with absolute times in seconds', () => {
    const cast = parseCast(
      [
        '{"version":2,"width":80,"height":24}',
        '[0.5,"o","$ "]',
        '[1.25,"i","l"]',
        '[1.3,"m","a marker"]',
        '[2,"o","l"]',
        '',
      ].join('\n'),
    );
    assert.deepEqual(cast, {
      cols: 80,
      rows: 24,
      events: [
        { t: 500, type: 'o', data: '$ ' },
        { t: 1250, type: 'i', data: 'l' },
        { t: 1300, type: 'm', data: 'a marker' },
        { t: 2000, type: 'o', data: 'l' },
      ],
    });
  });

  it('reads version 3, with times since the event before and comments', () => {
    const cast = parseCast(
      [
        '{"version":3,"term":{"cols":100,"rows":30}}',
        '# a comment',
        '[0.5,"o","a"]',
        '[0.25,"r","120x40"]',
        '[0.25,"o","b"]',
      ].join('\n'),
    );
    assert.equal(cast.cols, 100);
    assert.equal(cast.rows, 30);
    assert.deepEqual(cast.events, [
      { t: 500, type: 'o', data: 'a' },
      { t: 1000, type: 'o', data: 'b' },
    ]);
  });

  it('refuses a file that is not an asciicast', () => {
    assert.throws(() => parseCast('hello', '"x.cast"'), /"x.cast" is not an asciicast file/);
    assert.throws(() => parseCast('{"version":1,"width":80,"height":24}'), /versions 2 and 3/);
    assert.throws(() => parseCast('{"version":2}'), /size of the terminal/);
  });
});

describe('formatCast', () => {
  it('writes a version 2 file that parseCast reads back', () => {
    const cast = {
      cols: 90,
      rows: 20,
      events: [
        { t: 1500, type: 'i' as const, data: '\r' },
        { t: 120.4, type: 'o' as const, data: '\u001b[32mok\u001b[0m ✓\r\n' },
      ],
    };
    const text = formatCast(cast, 1_700_000_000_000);
    const [header, first] = text.split('\n');
    assert.deepEqual(JSON.parse(header), {
      version: 2,
      width: 90,
      height: 20,
      timestamp: 1_700_000_000,
      env: { TERM: 'xterm-256color' },
    });
    assert.deepEqual(JSON.parse(first), [0.12, 'o', '\u001b[32mok\u001b[0m ✓\r\n']);
    assert.deepEqual(parseCast(text).events, [
      { t: 120, type: 'o', data: cast.events[1].data },
      { t: 1500, type: 'i', data: '\r' },
    ]);
  });
});
