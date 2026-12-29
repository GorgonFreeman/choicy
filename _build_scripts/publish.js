import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { execSync, spawn } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.join(__dirname, '..');
const packageJsonPath = path.join(packageRoot, 'package.json');
const envPath = path.join(packageRoot, '.env');
const packageName = 'choicy';

const readPackageJson = () => JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

const writePackageJson = (packageJson) => {
  fs.writeFileSync(packageJsonPath, `${ JSON.stringify(packageJson, null, 2) }\n`);
};

const parseVersion = (version) => version.split('.').map((part) => Number(part) || 0);

const isVersionGreater = (left, right) => {
  const [leftMajor, leftMinor, leftPatch] = parseVersion(left);
  const [rightMajor, rightMinor, rightPatch] = parseVersion(right);

  if (leftMajor !== rightMajor) {
    return leftMajor > rightMajor;
  }

  if (leftMinor !== rightMinor) {
    return leftMinor > rightMinor;
  }

  return leftPatch > rightPatch;
};

const bumpPatch = (version) => {
  const [major, minor, patch] = parseVersion(version);
  return [major, minor, patch + 1].join('.');
};

const getPublishedVersion = () => {
  try {
    return execSync(`npm view ${ packageName } version`, {
      cwd: packageRoot,
      encoding: 'utf8',
    }).trim();
  } catch {
    return '';
  }
};

// Optional NPM_TOKEN from .env (or the shell). Without one, the normal npm login is used.
const applyNpmToken = () => {
  if (fs.existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const token = (process.env.NPM_TOKEN || '').trim();
  if (!token) {
    return null;
  }

  const npmrcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'choicy-npmrc-'));
  const npmrcPath = path.join(npmrcDir, '.npmrc');
  fs.writeFileSync(npmrcPath, `//registry.npmjs.org/:_authToken=${ token }\n`, { mode: 0o600 });
  process.env.npm_config_userconfig = npmrcPath;
  return npmrcDir;
};

const whoami = () => {
  try {
    return execSync('npm whoami', {
      cwd: packageRoot,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  } catch {
    return '';
  }
};

const login = () => {
  execSync('npm login', {
    cwd: packageRoot,
    stdio: 'inherit',
  });

  if (!whoami()) {
    throw new Error(`Still not logged in to npm. Use an account that can publish ${ packageName }.`);
  }
};

const ensureLoggedIn = (usingToken) => {
  const user = whoami();

  if (user) {
    console.log(`npm user: ${ user }`);
    return;
  }

  if (usingToken) {
    throw new Error('NPM_TOKEN is set but npm rejected it. It may have expired.');
  }

  console.log('Not logged in to npm. Running `npm login`…');
  login();
};

// stdin and stdout stay attached so npm can run its own 2FA prompt. stderr is shown and kept, to read the error code.
const runNpmPublish = () => new Promise((resolve, reject) => {
  // --ignore-scripts: nothing to build, so no lifecycle scripts are needed
  const child = spawn('npm', ['publish', '--ignore-scripts', ...process.argv.slice(2)], {
    cwd: packageRoot,
    stdio: ['inherit', 'inherit', 'pipe'],
  });
  let stderr = '';

  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    process.stderr.write(chunk);
  });
  child.on('error', reject);
  child.on('close', (code) => resolve({ ok: code === 0, stderr }));
});

// npm reports a missing or under-privileged login as a 404 on publish.
const isAccessError = (stderr) => /\b(E401|E403|E404|ENEEDAUTH)\b/.test(stderr)
  && !/previously published/i.test(stderr);

// Logging in again can't fix this one: the npm account has no 2FA, or the token can't bypass it.
const isTwoFactorError = (stderr) => /two-factor authentication.*required/i.test(stderr);

const throwIfTwoFactorError = (result, usingToken) => {
  if (result.ok || !isTwoFactorError(result.stderr)) {
    return;
  }

  throw new Error(usingToken
    ? `NPM_TOKEN can't publish without 2FA. Use a granular token with read and write access to ${ packageName } and "Bypass 2FA" on.`
    : 'npm needs 2FA to publish. Turn it on for your npm account, or set NPM_TOKEN in .env to a granular token with "Bypass 2FA" on.');
};

const askWithDefault = async (question, defaultAnswer) => {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const answer = await new Promise((resolve) => {
    rl.question(`${ question } [${ defaultAnswer }] `, resolve);
  });

  rl.close();
  return answer.trim() || defaultAnswer;
};

const publish = async () => {
  const npmrcDir = applyNpmToken();
  const usingToken = npmrcDir !== null;

  try {
    ensureLoggedIn(usingToken);

    const packageJson = readPackageJson();
    const localVersion = packageJson.version;
    const publishedVersion = getPublishedVersion();

    let version = localVersion;

    const localIsAhead = publishedVersion && isVersionGreater(localVersion, publishedVersion);

    if (!localIsAhead) {
      const latestVersion = publishedVersion || localVersion;
      const suggestedVersion = publishedVersion ? bumpPatch(latestVersion) : localVersion;
      version = await askWithDefault('What version should we use?', suggestedVersion);
    }

    packageJson.version = version;
    writePackageJson(packageJson);

    let result = await runNpmPublish();
    throwIfTwoFactorError(result, usingToken);

    if (!result.ok && isAccessError(result.stderr)) {
      if (usingToken) {
        throw new Error(`NPM_TOKEN can't publish ${ packageName }. Give it read and write access to ${ packageName }.`);
      }

      console.log(`This npm login can't publish ${ packageName }. Running \`npm login\`, then retrying once…`);
      login();
      result = await runNpmPublish();
      throwIfTwoFactorError(result, usingToken);
    }

    if (!result.ok) {
      throw new Error('npm publish failed, see the npm error above.');
    }

    console.log(`Published ${ packageName }@${ version }`);
  } finally {
    if (npmrcDir) {
      fs.rmSync(npmrcDir, { recursive: true, force: true });
    }
  }
};

publish().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
