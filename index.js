import readline from 'readline';
import chalk from 'chalk';
import { pathToFileURL } from 'url';

const chooseInteractive = async (
  choices,
  {
    question,
    titleProp,
    valueProp,
    oneChoice = false,
    skippable = false,
    index0 = false,
    presets = [],
    protectedChoices = [],
    alternateScreen = true,
    textNarrowing = true,
  } = {},
) => {

  for (const preset of presets) {
    if (typeof preset.key !== 'string') {
      throw new Error(`Preset key must be a string: ${ JSON.stringify(preset.key) }`);
    }

    const isArray = Array.isArray(preset.choices);

    if (oneChoice && isArray) {
      throw new Error(`Preset "${ preset.key }" choices must not be an array when oneChoice is set`);
    }

    if (!oneChoice && !isArray) {
      throw new Error(`Preset "${ preset.key }" choices must be an array`);
    }
  }

  const resolveTitle = (choice) => {
    if (typeof choice === 'string') {
      return choice;
    }
    
    return choice?.[titleProp] 
      || choice?.title 
      || choice?.name 
      || choice?.id 
      || `${JSON.stringify(choice).slice(0, 30)}…`
    ;
  };

  const resolveValue = (choice) => {
    return choice?.[valueProp] 
      || choice 
    ;
  };

  const enrichedChoices = {};
  let startingIndex = index0 ? 0 : 1;
  for (const choice of choices) {
    const title = resolveTitle(choice);
    const value = resolveValue(choice);
    enrichedChoices[startingIndex] = {
      title, 
      value, 
      isProtected: protectedChoices.includes(choice),
    };
    startingIndex++;
  }

  const allKeys = Object.keys(enrichedChoices);
  let keys = allKeys; // keys currently listed, narrowed while filtering
  const selected = new Set();
  let cursor = presets.length;
  let scrollOffset = 0;
  let buffer = '';
  let toggledWhileFiltering = false;
  let error = '';
  let linesPrinted = 0;
  let alternateScreenActive = false;

  const stripAnsi = (text) => String(text).replace(/\x1b\[[0-9;]*m/g, '');

  const resolveDisplay = (key) => {
    const { title, isProtected } = enrichedChoices[key];
    return `[${ key }] ${ isProtected ? '🔒 ' : '' }${ title }`;
  };

  // Everything typed filters, except CSVs of numbers, which only pick by key.
  const getFilter = () => {
    if (!textNarrowing) {
      return '';
    }
    const text = buffer.trim();
    return /^[\d\s,]*,[\d\s,]*$/.test(text) ? '' : text;
  };

  const getFilterRegex = () => new RegExp(getFilter().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

  // Underline the first match in a printed row, skipping its "> " cursor marker.
  const underlineMatch = (display) => {
    if (!getFilter()) {
      return display;
    }
    const row = display.slice(2);
    return `${ display.slice(0, 2) }${ row.replace(getFilterRegex(), (match) => chalk.underline(match)) }`;
  };

  const setBuffer = (value) => {
    const cursorKey = keys[cursor - presets.length];
    const wasFiltering = getFilter() !== '';
    const isWidening = value.length < buffer.length;

    buffer = value;
    toggledWhileFiltering = false;

    const filter = getFilter();

    if (filter) {
      const regex = getFilterRegex();
      keys = allKeys.filter((key) => regex.test(stripAnsi(resolveDisplay(key))));

      // An exact key wins, then backspacing stays on the same choice, otherwise go to the first match.
      const exactIndex = keys.indexOf(filter);
      const keptIndex = isWidening ? keys.indexOf(cursorKey) : -1;
      cursor = presets.length + Math.max(0, exactIndex === -1 ? keptIndex : exactIndex);
      scrollOffset = 0;
      return;
    }

    keys = allKeys;

    // Coming out of a filter, stay on the same choice in the full list.
    if (wasFiltering && cursor >= presets.length) {
      cursor = presets.length + Math.max(0, allKeys.indexOf(cursorKey));
    }
  };

  const terminalColumns = () => Math.max(1, process.stdout.columns || 80);

  // Keep every printed row to a single terminal line (no wrap).
  const clipToTerminal = (text) => {
    const max = Math.max(1, terminalColumns() - 1);
    return String(text).split('\n').map((line) => {
      const plain = stripAnsi(line);
      if (plain.length <= max) {
        return plain;
      }
      if (max === 1) {
        return '…';
      }
      return `${ plain.slice(0, max - 1) }…`;
    }).join('\n');
  };

  const enterAlternateScreen = () => {
    if (!alternateScreen || !process.stdout.isTTY || alternateScreenActive) {
      return;
    }
    process.stdout.write('\x1b[?1049h\x1b[H');
    alternateScreenActive = true;
    linesPrinted = 0;
  };

  const leaveAlternateScreen = () => {
    if (!alternateScreenActive) {
      return;
    }
    process.stdout.write('\x1b[?1049l');
    alternateScreenActive = false;
    linesPrinted = 0;
  };

  return new Promise((resolve, reject) => {

    const getChromeReserved = () => {
      let reserved = 2; // hint + input
      if (question) reserved += String(question).split('\n').length;
      if (error) reserved += 1;
      if (presets.length > 0) {
        reserved += 1 + presets.length + 1 + 1; // Presets: + items + blank + Choices:
      }
      return reserved;
    };

    const getScrollLayout = () => {
      const rows = process.stdout.rows || 24;
      const available = Math.max(1, rows - getChromeReserved());

      if (keys.length <= available) {
        scrollOffset = 0;
        return {
          maxChoices: keys.length,
          hasMoreAbove: false,
          hasMoreBelow: false,
        };
      }

      let maxChoices = Math.max(1, available - 2);

      const clampOffset = () => {
        scrollOffset = Math.max(0, Math.min(scrollOffset, Math.max(0, keys.length - maxChoices)));

        if (cursor >= presets.length) {
          const choiceIndex = cursor - presets.length;
          if (choiceIndex < scrollOffset) {
            scrollOffset = choiceIndex;
          } else if (choiceIndex >= scrollOffset + maxChoices) {
            scrollOffset = choiceIndex - maxChoices + 1;
          }
        }
      };

      clampOffset();
      let hasMoreAbove = scrollOffset > 0;
      let hasMoreBelow = scrollOffset + maxChoices < keys.length;
      maxChoices = Math.max(1, available - (hasMoreAbove ? 1 : 0) - (hasMoreBelow ? 1 : 0));
      clampOffset();
      hasMoreAbove = scrollOffset > 0;
      hasMoreBelow = scrollOffset + maxChoices < keys.length;

      return {
        maxChoices,
        hasMoreAbove,
        hasMoreBelow,
      };
    };

    const render = () => {
      if (linesPrinted > 0) {
        readline.moveCursor(process.stdout, 0, -linesPrinted);
        readline.cursorTo(process.stdout, 0);
        readline.clearScreenDown(process.stdout);
      }

      const { maxChoices, hasMoreAbove, hasMoreBelow } = getScrollLayout();
      const visibleKeys = keys.slice(scrollOffset, scrollOffset + maxChoices);
      const ellipsis = chalk.yellow('...');

      const lines = [];

      if (question) {
        clipToTerminal(question).split('\n').forEach((line) => lines.push(line));
      }

      if (presets.length > 0) {
        lines.push('Presets:');
        presets.forEach((preset, i) => {
          const presetChoices = Array.isArray(preset.choices) ? preset.choices : [preset.choices];
          const titles = presetChoices.map((choice) => resolveTitle(choice)).join(', ');
          const marker = i === cursor ? '>' : ' ';
          const display = clipToTerminal(`${ marker } [${ preset.key }] ${ titles }`);
          const isCursor = i === cursor;

          lines.push(isCursor ? chalk.bold(display) : display);
        });

        lines.push('');
        lines.push('Choices:');
      }

      if (hasMoreAbove) {
        lines.push(ellipsis);
      }

      visibleKeys.forEach((key, i) => {
        const choiceIndex = scrollOffset + i;
        const { isProtected } = enrichedChoices[key];
        const cursorIndex = presets.length + choiceIndex;
        const marker = cursorIndex === cursor ? '>' : ' ';
        const display = underlineMatch(clipToTerminal(`${ marker } ${ resolveDisplay(key) }`));
        const isSelected = selected.has(key);
        const isCursor = cursorIndex === cursor;

        let line = display;
        if (isProtected) {
          line = chalk.hex('#03fc98')(line); // TODO: Consider dark grey styling
        } else if (isSelected) {
          line = chalk.cyan(line);
        }
        if (isCursor) {
          line = chalk.bold(line);
        }

        lines.push(line);
      });

      if (keys.length === 0 && getFilter()) {
        lines.push(chalk.yellow('No matches'));
      }

      if (hasMoreBelow) {
        lines.push(ellipsis);
      }

      const typeHint = textNarrowing ? 'Type to filter, or a number/preset.' : 'Type a number/preset.';
      const hint = oneChoice
        ? `${ typeHint } Arrows + Space to choose.`
        : `${ typeHint } Arrows + Space to toggle, Enter when done.`;
      lines.push(clipToTerminal(hint));

      if (error) {
        lines.push(chalk.red(clipToTerminal(error)));
      }

      lines.push(clipToTerminal(`Input: ${ buffer }`));

      process.stdout.write(lines.join('\n') + '\n');
      linesPrinted = lines.length;
    };

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
      leaveAlternateScreen();
    };

    const finish = (value) => {
      cleanup();
      resolve(value);
    };

    const submitSelected = () => {
      if (!skippable && selected.size === 0) {
        error = `You must choose.`;
        setBuffer('');
        render();
        return;
      }

      finish(
        [...selected]
          .sort((a, b) => a - b)
          .map((key) => enrichedChoices[key].value)
      );
    };

    const chooseAtCursor = () => {
      if (cursor < presets.length) {
        finish(presets[cursor].choices);
        return;
      }

      const key = keys[cursor - presets.length];
      const choice = enrichedChoices[key];

      if (choice === undefined) {
        error = `No matching choice.`;
        render();
        return;
      }

      if (choice.isProtected) {
        error = `That choice is protected.`;
        render();
        return;
      }

      if (oneChoice) {
        finish(choice.value);
        return;
      }

      if (selected.has(key)) {
        selected.delete(key);
      } else {
        selected.add(key);
      }

      toggledWhileFiltering = getFilter() !== '';
      render();
    };

    const toggleChoiceKey = (key) => {
      const choice = enrichedChoices?.[key];

      if (choice === undefined) {
        return `Invalid choice: ${ key }`;
      }

      if (choice.isProtected) {
        return `That choice is protected: ${ key }`;
      }

      if (selected.has(key)) {
        selected.delete(key);
      } else {
        selected.add(key);
      }

      return '';
    };

    const submitBuffer = () => {
      const answer = buffer.trim();

      if (answer === '') {
        submitSelected();
        return;
      }

      const preset = presets.find((preset) => preset.key === answer);

      if (preset) {
        finish(preset.choices);
        return;
      }

      if (getFilter() && (keys.length > 0 || cursor < presets.length)) {
        // If Space already toggled choices under this filter, Enter only clears it.
        if (!toggledWhileFiltering) {
          error = '';
          chooseAtCursor();

          if (oneChoice || cursor < presets.length || error) {
            return;
          }
        }

        setBuffer('');
        render();
        return;
      }

      if (answer.includes(',')) {
        if (oneChoice) {
          error = `CSV is not supported when oneChoice is set.`;
          setBuffer('');
          render();
          return;
        }

        const parts = answer.split(',').map((part) => part.trim());
        const errors = [];

        for (const part of parts) {
          if (part === '') {
            continue;
          }

          const partError = toggleChoiceKey(part);
          if (partError) {
            errors.push(partError);
          }
        }

        setBuffer('');
        error = errors.join('; ');
        render();
        return;
      }

      if (oneChoice) {
        const choice = enrichedChoices?.[answer];

        if (choice === undefined) {
          error = `Invalid choice: ${ answer }`;
          setBuffer('');
          render();
          return;
        }

        if (choice.isProtected) {
          error = `That choice is protected.`;
          setBuffer('');
          render();
          return;
        }

        finish(choice.value);
        return;
      }

      error = toggleChoiceKey(answer);
      setBuffer('');
      render();
    };

    const onKeypress = (str, key) => {
      if (key?.ctrl && key.name === 'c') {
        cleanup();
        reject(new Error('cancelled'));
        return;
      }

      if (key?.name === 'up') {
        cursor = Math.max(0, cursor - 1);
        render();
        return;
      }

      if (key?.name === 'down') {
        cursor = Math.min(presets.length + Math.max(1, keys.length) - 1, cursor + 1);
        render();
        return;
      }

      if (key?.name === 'space') {
        chooseAtCursor();
        return;
      }

      if (key?.name === 'return') {
        submitBuffer();
        return;
      }

      if (key?.name === 'backspace') {
        setBuffer(buffer.slice(0, -1));
        render();
        return;
      }

      if (str && /^[\x20-\x7e]$/.test(str)) {
        setBuffer(buffer + str);
        error = '';
        render();
      }
    };

    readline.emitKeypressEvents(process.stdin);
    if (process.stdin.isTTY) {
      process.stdin.setRawMode(true);
    }
    process.stdin.resume();
    process.stdin.on('keypress', onKeypress);

    enterAlternateScreen();
    render();
  });
};

export default chooseInteractive;

// Demo, only runs when execu ted directly
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  (async () => {
    const result = await chooseInteractive(
      [
        'Tomato',
        'Pineapple',
        'Mushroom',
        'Cheese',
        'Pepperoni',
        'Sausage',
        'Onion',
        'Ham',
        'Olives',
        'Artichoke',
        'Eggplant',
        'Bacon',
        'Jalapeno',
        'Anchovies',
      ],
      {
        question: 'What would you like on your pizza?',
        presets: [
          {
            key: 'hawaiian',
            choices: [
              'Tomato',
              'Cheese',
              'Pineapple',
              'Ham',
            ],
          },
        ],
        protectedChoices: [
          'Olives',
        ],
      },
    );
    console.log('\nResult:', result);
    process.exit(0);
  })().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}