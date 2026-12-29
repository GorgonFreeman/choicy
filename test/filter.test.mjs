import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const indexUrl = new URL('../index.js', import.meta.url).href;
const DOWN = '\x1b[B';
const UP = '\x1b[A';
const CANCEL = '\x03';

const hundred = Array.from({ length: 100 }, (_, i) => `option ${ i + 1 }`);
hundred[3] = 'Shogun';
hundred[20] = 'shommm';
hundred[97] = 'shoggoth';

// Runs choicy in a child process, feeding it keystrokes. Returns the last screen and the result.
const run = (input, { choices = hundred, color = '0', ...options } = {}) => {
  const script = `
    import choicy from ${ JSON.stringify(indexUrl) };
    const done = (outcome) => { process.stdout.write('@@' + JSON.stringify(outcome)); process.exit(0); };
    choicy(${ JSON.stringify(choices) }, ${ JSON.stringify(options) })
      .then((result) => done({ result }), (error) => done({ error: error.message }));
  `;
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    input,
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, FORCE_COLOR: color },
  });
  const [screens, outcome] = stdout.split('@@');
  assert.ok(outcome, `no outcome: ${ stderr }`);
  return { screen: screens.split('\x1b[0J').at(-1), ...JSON.parse(outcome) };
};

const listed = (screen) => screen.split('\n').filter((line) => /^[> ] \[\d+\]/.test(line));

test('typing narrows the list and keeps original numbers', () => {
  const { screen } = run(`sho${ CANCEL }`);
  assert.deepEqual(listed(screen), ['> [4] Shogun', '  [21] shommm', '  [98] shoggoth']);
});

test('backspacing restores the full list, on the same choice', () => {
  const { screen } = run(`shom${ '\x7f'.repeat(4) }${ CANCEL }`);
  assert.ok(listed(screen).length > 3);
  assert.ok(listed(screen).includes('> [21] shommm'));
});

test('numbers filter by key too, with the exact key highlighted', () => {
  const choices = ['no. 12', ...Array.from({ length: 12 }, () => 'x')];
  assert.deepEqual(listed(run(`12${ CANCEL }`, { choices }).screen), ['  [1] no. 12', '> [12] x']);
  assert.deepEqual(listed(run(`[9${ CANCEL }`, { choices }).screen), ['> [9] x']);
});

test('regex characters are matched literally', () => {
  assert.deepEqual(listed(run(`(.*${ CANCEL }`, { choices: ['abc', 'a(.*)'] }).screen), ['> [2] a(.*)']);
});

test('the match is underlined, inside the selected and cursor styles', () => {
  const { screen } = run(`HO ${ CANCEL }`, { choices: ['shogun', 'pear'], color: '1' });
  assert.ok(screen.includes('\x1b[1m\x1b[36m> [1] s\x1b[4mho\x1b[24mgun\x1b[39m\x1b[22m'), JSON.stringify(screen));
});

test('picking by number still works', () => {
  assert.ok(listed(run(`98,${ CANCEL }`).screen).length > 3);
  assert.deepEqual(run('4\r2\r\r').result, ['option 2', 'Shogun']);
  assert.match(run(`101\r${ CANCEL }`).screen, /Invalid choice: 101/);
  assert.deepEqual(run('98,4\r\r').result, ['Shogun', 'shoggoth']);
  assert.equal(run('21\r', { oneChoice: true }).result, 'shommm');
});

test('Enter picks the highlighted match', () => {
  assert.deepEqual(run('sho\r\r').result, ['Shogun']);
  assert.equal(run(`sho${ DOWN }${ DOWN }\r`, { oneChoice: true }).result, 'shoggoth');
});

test('Space toggles several matches, then Enter clears the filter without toggling', () => {
  const { result } = run(`sho ${ DOWN } \r\r`);
  assert.deepEqual(result, ['Shogun', 'shommm']);
});

test('selections persist across filters', () => {
  assert.deepEqual(run('shogg\rshom\r\r').result, ['shommm', 'shoggoth']);
});

test('no matches: shows a message and selects nothing', () => {
  const presets = [{ key: 'pre', choices: ['a'] }];
  const { screen, error } = run(`zzz${ DOWN } ${ CANCEL }`, { presets });
  assert.match(screen, /No matches/);
  assert.match(screen, /No matching choice/);
  assert.equal(error, 'cancelled');
  assert.match(run(`zzz\r${ CANCEL }`).screen, /Invalid choice: zzz/);
});

test('presets still work by key and by cursor', () => {
  const presets = [{ key: 'sho', choices: ['preset'] }];
  assert.deepEqual(run('sho\r', { presets }).result, ['preset']);
  assert.deepEqual(run(`shog${ UP }\r`, { presets }).result, ['preset']);
});

test('protected matches cannot be picked', () => {
  const { screen } = run(`shom\r${ CANCEL }`, { protectedChoices: ['shommm'] });
  assert.match(screen, /That choice is protected/);
});

test('index0 numbering and non-string titles', () => {
  assert.deepEqual(listed(run(`b${ CANCEL }`, { choices: ['a', 'b'], index0: true }).screen), ['> [1] b']);
  assert.deepEqual(run('b\r\r', { choices: [{ id: 7 }, { id: 'b' }] }).result, [{ id: 'b' }]);
});

test('textNarrowing: false turns filtering off', () => {
  const off = { textNarrowing: false };
  const { screen } = run(`sho${ CANCEL }`, { ...off, color: '1' });
  assert.ok(screen.includes('[1] option 1\x1b[22m\n  [2] option 2\n'), JSON.stringify(screen));
  assert.ok(!screen.includes('\x1b[4m'));
  assert.doesNotMatch(screen, /filter/);
  assert.match(run(`sho\r${ CANCEL }`, off).screen, /Invalid choice: sho/);
  assert.deepEqual(run(`2${ DOWN }\r\r`, off).result, ['option 2']);
  assert.deepEqual(run('pre\r', { ...off, presets: [{ key: 'pre', choices: ['a'] }] }).result, ['a']);
});
